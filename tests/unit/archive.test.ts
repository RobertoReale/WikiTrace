// The synthetic archives every later test and budget reads: deterministic, fast, and shaped like
// a real reader's archive where the graph cares (PLAN.md task 0.3).

import { describe, expect, it } from 'vitest';
import type { Archive, Facts, TopicId } from '../../src/core/types';
import {
  DEFAULT_END,
  UPSTREAM,
  archivePreset,
  generateArchive,
  hash53,
  historyPreset,
  type GeneratedArchive,
} from '../fixtures/archive';

const DAY = 86_400_000;

/** The subject of each page: its `qid`, or the page itself (BRIEF.md section 10). */
function subjectsOf(archive: Archive): Map<string, string> {
  const qids = new Map(archive.facts.map((f) => [f.key, f.qid]));
  return new Map(archive.pages.map((p) => {
    const qid = qids.get(p.key);
    return [p.key, qid === undefined ? `page:${p.key}` : `qid:${qid}`];
  }));
}

function pair(a: string, b: string): string {
  return a < b ? `${a}\n${b}` : `${b}\n${a}`;
}

interface Connections {
  /** Distinct pairs of subjects joined by a link, a trail or an `about` (BRIEF.md section 10). */
  subjectPairs: Set<string>;
  /** Page-level links: [from key, to key], resolved through title hashes. */
  links: [string, string][];
  /** Every page that takes part in any connection, shared tags included. */
  touched: Set<string>;
}

function connections(archive: Archive): Connections {
  const subject = subjectsOf(archive);
  const sub = (key: string): string => subject.get(key) ?? `page:${key}`;
  const owner = new Map<number, string>();
  for (const f of archive.facts) for (const h of f.titleHashes) owner.set(h, f.key);
  const subjectPairs = new Set<string>();
  const links: [string, string][] = [];
  const touched = new Set<string>();
  const connect = (a: string, b: string): void => {
    if (sub(a) === sub(b)) return;
    subjectPairs.add(pair(sub(a), sub(b)));
    touched.add(a);
    touched.add(b);
  };
  for (const f of archive.facts) {
    for (const h of f.linkHashes) {
      const target = owner.get(h);
      if (target === undefined) continue;
      links.push([f.key, target]);
      connect(f.key, target);
    }
  }
  for (const v of archive.visits) if (v.from !== undefined) connect(v.from, v.page);
  const pageOfQid = new Map<string, string>();
  for (const f of archive.facts) if (f.qid !== undefined) pageOfQid.set(f.qid, f.key);
  for (const f of archive.facts) {
    for (const qid of f.concepts) {
      const page = pageOfQid.get(qid);
      if (page !== undefined) connect(f.key, page);
    }
  }
  const byTag = new Map<string, string[]>();
  for (const f of archive.facts) for (const t of f.tags) byTag.set(t, [...(byTag.get(t) ?? []), f.key]);
  for (const keys of byTag.values()) if (keys.length > 1) for (const k of keys) touched.add(k);
  return { subjectPairs, links, touched };
}

function factsByKey(archive: Archive): Map<string, Facts> {
  return new Map(archive.facts.map((f) => [f.key, f]));
}

const topicOfUpstream = new Map<string, TopicId>();
for (const [topic, names] of Object.entries(UPSTREAM) as [TopicId, readonly string[]][]) {
  for (const name of names) topicOfUpstream.set(name, topic);
}

let mediumCache: GeneratedArchive | undefined;
function medium(): GeneratedArchive {
  mediumCache ??= archivePreset('medium');
  return mediumCache;
}

describe('generateArchive', () => {
  it('gives an identical archive for the same seed, and another for another seed', () => {
    expect(generateArchive({ seed: 7, subjects: 300 })).toEqual(generateArchive({ seed: 7, subjects: 300 }));
    expect(archivePreset('medium', 'x')).toEqual(archivePreset('medium', 'x'));
    const a = generateArchive({ seed: 7, subjects: 300 }).archive.pages.map((p) => p.key);
    const b = generateArchive({ seed: 8, subjects: 300 }).archive.pages.map((p) => p.key);
    expect(a).not.toEqual(b);
  });

  it('has exactly the requested number of subjects, at any size', () => {
    for (const n of [0, 1, 7, 37, 200, 2000]) {
      const { archive, truth } = generateArchive({ seed: n, subjects: n });
      expect(new Set(subjectsOf(archive).values()).size).toBe(n);
      expect(truth.subjects).toBe(n);
    }
  });

  it('builds the large preset in under 5 s, with 10,000 subjects and at least 60,000 candidate edges', () => {
    const started = performance.now();
    const { archive } = archivePreset('large');
    const elapsed = performance.now() - started;
    expect(elapsed).toBeLessThan(5000);
    expect(new Set(subjectsOf(archive).values()).size).toBe(10_000);
    expect(connections(archive).subjectPairs.size).toBeGreaterThanOrEqual(60_000);
  });

  it('puts pages on the three sites, with keys and URLs in their shape', () => {
    const { archive } = medium();
    const sites = new Set(archive.pages.map((p) => p.site));
    expect([...sites].sort()).toEqual(['ilpost', 'treccani', 'wikipedia']);
    expect(new Set(archive.pages.map((p) => p.key)).size).toBe(archive.pages.length);
    for (const p of archive.pages) {
      expect(p.kind).toBe('article');
      if (p.site === 'wikipedia') {
        expect(p.key).toBe(`wiki:${p.lang ?? '?'}:${p.title}`);
        expect(p.url.startsWith(`https://${p.lang ?? '?'}.wikipedia.org/wiki/`)).toBe(true);
        expect(decodeURIComponent(p.url.split('/wiki/')[1] ?? '').replaceAll('_', ' ')).toBe(p.title);
      } else if (p.site === 'treccani') {
        expect(p.key).toMatch(/^treccani:(enciclopedia|vocabolario)\/[a-z0-9-]+(_\([a-z-]+\))?$/);
        expect(p.url.toLowerCase()).toBe(`https://www.treccani.it/${p.key.slice('treccani:'.length)}/`);
      } else {
        expect(p.key).toMatch(/^ilpost:\d{4}\/\d{2}\/\d{2}\/[a-z0-9-]+$/);
        expect(p.url).toBe(`https://www.ilpost.it/${p.key.slice('ilpost:'.length)}/`);
      }
    }
  });

  it('reads one subject on several sites through a shared qid', () => {
    const { archive } = medium();
    const site = new Map(archive.pages.map((p) => [p.key, p.site]));
    const spaces = new Map<string, Set<string>>();
    for (const f of archive.facts) {
      if (f.qid === undefined) continue;
      const lang = archive.pages.find((p) => p.key === f.key)?.lang ?? '';
      spaces.set(f.qid, (spaces.get(f.qid) ?? new Set()).add(`${site.get(f.key) ?? ''}:${lang}`));
    }
    const all = [...spaces.values()];
    expect(all.filter((s) => s.has('wikipedia:it') && s.has('wikipedia:en')).length).toBeGreaterThan(100);
    expect(all.filter((s) => s.has('treccani:') && s.size > 1).length).toBeGreaterThan(50);
  });

  it('spreads visits in sessions over two years, with counts derived from them', () => {
    const { archive } = medium();
    const { visits, pages } = archive;
    const times = visits.map((v) => v.time);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    const span = (times.at(-1) ?? 0) - (times[0] ?? 0);
    expect(span).toBeGreaterThan(700 * DAY);
    expect(span).toBeLessThanOrEqual(730 * DAY);

    const lastSeen = new Map<string, number>();
    for (const v of visits) {
      // No two visits to one page within 2 s: those would be one visit (BRIEF.md section 5).
      expect(v.time - (lastSeen.get(v.page) ?? -Infinity)).toBeGreaterThan(2000);
      if (v.from !== undefined) {
        const fromTime = lastSeen.get(v.from);
        expect(fromTime).toBeDefined();
        expect(v.time - (fromTime ?? 0)).toBeLessThanOrEqual(30 * 60_000);
      }
      lastSeen.set(v.page, v.time);
    }
    for (const p of pages) {
      const own = visits.filter((v) => v.page === p.key).map((v) => v.time);
      expect(p.visitCount).toBe(own.length);
      expect(p.firstVisit).toBe(Math.min(...own));
      expect(p.lastVisit).toBe(Math.max(...own));
    }
    expect(visits.length).toBeGreaterThan(pages.length * 1.5);
    const hows = new Set(visits.map((v) => `${v.how}:${v.from === undefined ? 'no origin' : 'origin'}`));
    for (const how of ['link:origin', 'link:no origin', 'newtab:origin', 'typed:no origin', 'other:no origin']) {
      expect(hows).toContain(how);
    }
    const sessionStarts = visits.filter((v, i) => i === 0 || v.time - (visits[i - 1]?.time ?? 0) > 30 * 60_000).length;
    expect(visits.length / sessionStarts).toBeGreaterThan(2);
  });

  it('leaves 5 % of the pages without facts', () => {
    const { archive, truth } = medium();
    const facts = factsByKey(archive);
    const without = archive.pages.filter((p) => !facts.has(p.key)).map((p) => p.key);
    expect(Math.abs(without.length - archive.pages.length * 0.05)).toBeLessThanOrEqual(1);
    expect(without).toEqual(truth.noFacts);
  });

  it('has a few pages with facts and no connection at all', () => {
    const { archive, truth } = medium();
    const facts = factsByKey(archive);
    expect(truth.isolated.length).toBeGreaterThanOrEqual(10);
    const { touched } = connections(archive);
    for (const key of truth.isolated) {
      expect(facts.has(key)).toBe(true);
      expect(touched.has(key)).toBe(false);
    }
  });

  it('has a few hubs, linked from pages of every community', () => {
    const { archive, truth } = medium();
    const hubs = new Set(truth.hubs);
    const hubItalian = truth.hubs.filter((k) => k.startsWith('wiki:it:'));
    expect(hubItalian.length).toBeGreaterThanOrEqual(3);
    expect(hubItalian.length).toBeLessThanOrEqual(12);
    const { links } = connections(archive);
    const themed = truth.communities.filter((c) => !c.hub).map((c) => c.id);
    const linkingItalian = new Set(links.filter(([from]) => from.startsWith('wiki:it:')).map(([from]) => from)).size;
    const inbound = new Map<string, Set<string>>();
    for (const [from, to] of links) inbound.set(to, (inbound.get(to) ?? new Set()).add(from));
    for (const hub of hubItalian) {
      const sources = [...(inbound.get(hub) ?? [])];
      expect(sources.length).toBeGreaterThan(linkingItalian * 0.2);
      const reached = new Set(sources.map((k) => truth.community.get(k)));
      expect(themed.filter((c) => reached.has(c)).length).toBeGreaterThanOrEqual(themed.length * 0.9);
    }
    const ordinary = [...inbound.entries()].filter(([k]) => !hubs.has(k)).map(([, s]) => s.size).sort((a, b) => a - b);
    const median = ordinary[Math.floor(ordinary.length / 2)] ?? 0;
    for (const hub of hubItalian) expect(inbound.get(hub)?.size ?? 0).toBeGreaterThan(median * 10);
  });

  it('groups subjects in themed communities that their links mostly stay inside', () => {
    const { archive, truth } = medium();
    expect(truth.communities.filter((c) => !c.hub).length).toBe(40);
    const hubs = new Set(truth.hubs);
    const between = connections(archive).links.filter(([a, b]) => !hubs.has(a) && !hubs.has(b));
    const inside = between.filter(([a, b]) => truth.community.get(a) === truth.community.get(b)).length;
    expect(inside / between.length).toBeGreaterThan(0.85);

    // A Wikipedia page's strongest topic is its community's, most of the time; some have none.
    const topicOf = new Map(truth.communities.map((c) => [c.id, c.topic]));
    let matching = 0;
    let withTopics = 0;
    let without = 0;
    for (const f of archive.facts) {
      if (!f.key.startsWith('wiki:') || hubs.has(f.key)) continue;
      if (Object.keys(f.rawTopics).length === 0) {
        without++;
        continue;
      }
      withTopics++;
      // Places and biographies count last (BRIEF.md section 9), unless places are the theme.
      const theme = topicOf.get(truth.community.get(f.key) ?? -1);
      const scores = Object.entries(f.rawTopics).filter(
        ([name]) => !name.startsWith('Culture.Biography') && (theme === 'places' || !name.startsWith('Geography')),
      );
      const best = scores.sort((x, y) => y[1] - x[1])[0]?.[0] ?? '';
      if (topicOfUpstream.get(best) === theme) matching++;
    }
    expect(matching / withTopics).toBeGreaterThan(0.9);
    expect(without / (without + withTopics)).toBeGreaterThan(0.05);
    for (const f of archive.facts) {
      for (const [name, score] of Object.entries(f.rawTopics)) {
        expect(name === 'Culture.Biography.Biography*' || topicOfUpstream.has(name)).toBe(true);
        expect(score).toBeGreaterThan(0);
        expect(score).toBeLessThanOrEqual(1);
      }
    }
  });

  it('tags Il Post articles with subjects of the archive, and Treccani entries with categories', () => {
    const { archive } = medium();
    const qids = new Set(archive.facts.flatMap((f) => (f.qid === undefined ? [] : [f.qid])));
    const ilpost = archive.facts.filter((f) => f.key.startsWith('ilpost:'));
    expect(ilpost.length).toBeGreaterThan(100);
    for (const f of ilpost) {
      expect(f.categories).toHaveLength(1);
      expect(f.tags.length).toBeGreaterThan(0);
      for (const q of f.concepts) expect(qids.has(q)).toBe(true);
    }
    expect(ilpost.filter((f) => f.concepts.length > 0).length).toBeGreaterThan(ilpost.length / 2);
    for (const f of archive.facts.filter((x) => x.key.startsWith('treccani:'))) expect(f.categories.length).toBeGreaterThan(0);
  });

  it('resolves every alias to a page whose title hashes include it', () => {
    const { archive } = medium();
    const facts = factsByKey(archive);
    expect(archive.aliases.length).toBeGreaterThan(10);
    for (const a of archive.aliases) {
      expect([...(facts.get(a.key)?.titleHashes ?? [])]).toContain(hash53(a.alias));
      expect(archive.pages.some((p) => p.key === a.alias)).toBe(false);
    }
  });
});

describe('historyPreset', () => {
  const onSite = /^https:\/\/((it|en)(\.m)?\.wikipedia\.org|www\.treccani\.it|www\.ilpost\.it)\//;

  it('has 20,000 entries, 5,000 of them on our sites, and is the same for the same seed', () => {
    const history = historyPreset();
    const { entries, archive, keyOf } = history;
    expect(entries).toHaveLength(20_000);
    expect(new Set(entries.map((e) => e.url)).size).toBe(20_000);
    const ours = entries.filter((e) => onSite.test(e.url));
    expect(ours).toHaveLength(5_000);
    expect(entries.some((e) => !onSite.test(e.url) && /wiki|treccani|ilpost/.test(e.url))).toBe(true);

    const keys = new Set(archive.pages.map((p) => p.key));
    for (const e of ours) expect(keys.has(keyOf.get(e.url) ?? '')).toBe(true);
    const sections = ours.filter((e) => e.url.includes('#'));
    expect(sections.length).toBeGreaterThan(0);
    expect(archive.pages).toHaveLength(5_000 - sections.length);
    expect(ours.some((e) => e.url.includes('.m.wikipedia.org'))).toBe(true);

    for (const e of entries) {
      expect(e.visits.length).toBeGreaterThan(0);
      for (const v of e.visits) {
        expect(v.time).toBeGreaterThan(DEFAULT_END - 90 * DAY);
        expect(v.time).toBeLessThanOrEqual(DEFAULT_END);
      }
    }
    expect(historyPreset()).toEqual(history);
  });
});
