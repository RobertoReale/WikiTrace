// What a batch of visits changes (src/core/visits.ts), without a database: the 2-second rule,
// the visit that knows its `from`, removed pages, aliases, titles and derived counts. The same
// rules on IndexedDB, and the properties over random batches, are in record.test.ts.

import { describe, expect, it } from 'vitest';
import { identifyKey, identifyPage } from '../../src/core/keys';
import type { Page, Visit } from '../../src/core/types';
import {
  DUPLICATE_WINDOW,
  identifyVisits,
  planVisits,
  resolveKey,
  type ArchiveSlice,
  type VisitInput,
} from '../../src/core/visits';
import { archivePreset } from '../fixtures/archive';

const T0 = Date.UTC(2026, 5, 1, 10, 0, 0);
const ENTROPIA = 'https://it.wikipedia.org/wiki/Entropia';
const CALORE = 'https://it.wikipedia.org/wiki/Calore';

function input(time: number, extra: Partial<VisitInput> = {}): VisitInput {
  return { url: ENTROPIA, time: T0 + time, how: 'link', source: 'history', ...extra };
}

function slice(extra: Partial<ArchiveSlice> = {}): ArchiveSlice {
  return { aliases: new Map(), pages: new Map(), visits: new Map(), removed: new Map(), ...extra };
}

function plan(inputs: VisitInput[], state: ArchiveSlice = slice()) {
  return planVisits(identifyVisits(inputs), state);
}

/** The visits a plan writes, without the page key, times relative to T0. */
function times(visits: Visit[]) {
  return visits.map(({ time, until }) => (until === undefined ? [time - T0] : [time - T0, until - T0]));
}

describe('identifyKey', () => {
  it('gives back every key of a generated archive, its aliases included, from an address', () => {
    const { archive } = archivePreset('small');
    const keys = [...archive.pages.map((p) => p.key), ...archive.aliases.map((a) => a.alias)];
    const lost = keys.filter((key) => identifyKey(key)?.key !== key);
    expect(lost).toEqual([]);
    expect(keys.length).toBeGreaterThan(200);
  });

  it.each([
    'wiki:it:Roma',
    'wiki:it:Roma?action=history',
    'wiki:en:Who?',
    'wiki:en:AC/DC',
    'wiki:it:Discussione:Roma',
    'wiki:zh-min-nan:Tâi-oân',
    'treccani:',
    'treccani:enciclopedia/entropia_(enciclopedia-della-scienza-e-della-tecnica)',
    'treccani:magazine/lingua_italiana/articoli/scritto_e_parlato/tartaglione.html',
    'treccani:enciclopedia/ricerca/entropia',
    'ilpost:2026/01/02/una-storia',
    'ilpost:tag/wikipedia',
    'ilpost:',
    'ilpost:100%',
  ])('gives back %s', (key) => {
    expect(identifyKey(key)?.key).toBe(key);
  });

  it('identifies the page as a visit of its address would', () => {
    expect(identifyKey('wiki:it:Roma?action=history')).toEqual(identifyPage('https://it.wikipedia.org/w/index.php?title=Roma&action=history'));
    expect(identifyKey('treccani:enciclopedia/entropia')?.url).toBe('https://www.treccani.it/enciclopedia/entropia/');
  });

  it('needs the custom site registered, and gives null for a key no address gives', () => {
    const custom = [{ host: 'example.org' }];
    expect(identifyKey('web:example.org/a/b?x=1&y=2', custom)?.key).toBe('web:example.org/a/b?x=1&y=2');
    expect(identifyKey('web:example.org/a/b?x=1&y=2')).toBeNull();
    expect(identifyKey('unknown:x')).toBeNull();
    expect(identifyKey('')).toBeNull();
  });
});

describe('identifyVisits', () => {
  it('counts the inputs that name no tracked page or have no valid time, how or source', () => {
    const inputs = [
      input(0),
      input(0, { url: 'https://example.com/x' }),
      input(0, { url: 'not an address' }),
      { ...input(0), time: Number.NaN },
      { ...input(0), time: -1 },
      { ...input(0), time: '5' as unknown as number },
      { ...input(0), how: 'jump' as VisitInput['how'] },
      { ...input(0), source: 'sync' as VisitInput['source'] },
      { time: T0, how: 'link', source: 'live' } as VisitInput,
    ];
    const batch = identifyVisits(inputs);
    expect(batch.invalid).toBe(8);
    expect(batch.reports).toHaveLength(1);
  });

  it('drops a from that names no tracked page, and cleans titles', () => {
    const [a, b] = identifyVisits([
      input(0, { fromUrl: 'https://example.com/', title: '  Entropia \n fisica ' }),
      input(5000, { fromUrl: CALORE, title: '   ' }),
    ]).reports;
    expect(a?.from).toBeUndefined();
    expect(a?.title).toBe('Entropia fisica');
    expect(b?.from).toBe('wiki:it:Calore');
    expect(b?.title).toBeUndefined();
  });
});

describe('the 2-second rule', () => {
  it(`makes reports at most ${String(DUPLICATE_WINDOW)} ms apart one visit, and keeps reports further apart`, () => {
    expect(times(plan([input(0), input(DUPLICATE_WINDOW)]).put)).toEqual([[0, 2000]]);
    expect(times(plan([input(0), input(DUPLICATE_WINDOW + 1)]).put)).toEqual([[0], [2001]]);
  });

  it('chains reports: each within 2 s of the next is one visit, spanning all of them', () => {
    expect(times(plan([input(3000), input(0), input(1500)]).put)).toEqual([[0, 3000]]);
  });

  it('lets the report that knows its from win, whatever the order, keeping the earliest time', () => {
    const withFrom = input(800, { fromUrl: CALORE, source: 'live', how: 'newtab' });
    for (const inputs of [
      [input(0), withFrom],
      [withFrom, input(0)],
    ]) {
      const [visit] = plan(inputs).put;
      expect(visit).toEqual({ page: 'wiki:it:Entropia', time: T0, until: T0 + 800, from: 'wiki:it:Calore', how: 'newtab', source: 'live' });
    }
  });

  it('prefers live tracking, then the more precise how, when both or neither know their from', () => {
    const [a] = plan([input(0, { source: 'takeout', how: 'link' }), input(10, { source: 'live', how: 'other' })]).put;
    expect([a?.source, a?.how]).toEqual(['live', 'other']);
    const [b] = plan([input(0, { how: 'typed' }), input(10, { how: 'link' })]).put;
    expect(b?.how).toBe('link');
  });

  it('drops a from that is the page itself', () => {
    const [visit] = plan([input(0, { fromUrl: 'https://it.m.wikipedia.org/wiki/Entropia#Storia' })]).put;
    expect(visit?.from).toBeUndefined();
  });

  it('joins a report to a stored visit through its span, and counts it as known', () => {
    const stored: Visit = { id: 7, page: 'wiki:it:Entropia', time: T0, until: T0 + 3000, how: 'link', source: 'live' };
    const result = plan([input(4900)], slice({ visits: new Map([['wiki:it:Entropia', [stored]]]) }));
    expect(result.put).toEqual([{ ...stored, until: T0 + 4900 }]);
    expect(result.counts).toEqual({ added: 0, known: 1, skipped: 0, invalid: 0 });
  });

  it('merges two stored visits that a report bridges, keeping the smaller id', () => {
    const a: Visit = { id: 3, page: 'wiki:it:Entropia', time: T0, how: 'link', source: 'live' };
    const b: Visit = { id: 2, page: 'wiki:it:Entropia', time: T0 + 3500, how: 'link', source: 'history', from: 'wiki:it:Calore' };
    const result = plan([input(1800)], slice({ visits: new Map([['wiki:it:Entropia', [a, b]]]) }));
    expect(result.deleted).toEqual([3]);
    expect(result.put).toEqual([{ ...b, time: T0, until: T0 + 3500 }]);
  });

  it('counts one visit added for each new visit and the other reports of it as known', () => {
    const result = plan([input(0), input(500), input(10_000), input(0, { url: 'https://example.com/' })]);
    expect(result.counts).toEqual({ added: 2, known: 1, skipped: 0, invalid: 1 });
  });
});

describe('pages', () => {
  it('creates the page with counts derived from its visits', () => {
    const { pages } = plan([input(60_000), input(0), input(1000)]);
    expect(pages).toEqual([
      {
        key: 'wiki:it:Entropia',
        site: 'wikipedia',
        kind: 'article',
        lang: 'it',
        url: ENTROPIA,
        title: 'Entropia',
        firstVisit: T0,
        lastVisit: T0 + 60_000,
        visitCount: 2,
      },
    ]);
  });

  it('keeps a stored page as it is when nothing changes, and its kind when its counts do', () => {
    const page: Page = { key: 'wiki:it:Entropia', site: 'wikipedia', kind: 'other', lang: 'it', url: ENTROPIA, title: 'Entropia', firstVisit: T0, lastVisit: T0, visitCount: 1 };
    const visit: Visit = { id: 1, page: 'wiki:it:Entropia', time: T0, how: 'link', source: 'live' };
    const state = slice({ pages: new Map([[page.key, page]]), visits: new Map([[page.key, [visit]]]) });
    expect(plan([input(0)], state).pages).toEqual([]);
    expect(plan([input(9000)], state).pages).toEqual([{ ...page, lastVisit: T0 + 9000, visitCount: 2 }]);
  });

  it('lets the page own title replace the one read from its address, and not the other way round', () => {
    const treccani = 'https://www.treccani.it/enciclopedia/entropia/';
    const [byAddress] = plan([input(0, { url: treccani })]).pages;
    expect(byAddress?.title).toBe('entropia');
    const [own] = plan([input(0, { url: treccani }), input(9000, { url: treccani, title: 'Entropia' })]).pages;
    if (!own) throw new Error('no page planned');
    expect(own.title).toBe('Entropia');
    const stored: Page = { ...own, visitCount: 2 };
    const [kept] = plan([input(20_000, { url: treccani })], slice({ pages: new Map([[stored.key, stored]]) })).pages;
    expect(kept?.title).toBe('Entropia');
  });

  it('keeps, of two own titles, the one that sorts first, so a site suffix loses', () => {
    for (const order of [
      ['Entropia (fisica) - Wikipedia', 'Entropia (fisica)'],
      ['Entropia (fisica)', 'Entropia (fisica) - Wikipedia'],
    ]) {
      const [page] = plan(order.map((title, i) => input(i * 10_000, { title }))).pages;
      expect(page?.title).toBe('Entropia (fisica)');
    }
  });

  it('keeps the address that sorts first among the forms visited', () => {
    const [page] = plan([
      input(0, { url: 'https://www.treccani.it/enciclopedia/entropia/' }),
      input(9000, { url: 'https://www.treccani.it/enciclopedia/Entropia' }),
    ]).pages;
    expect(page?.url).toBe('https://www.treccani.it/enciclopedia/Entropia');
  });
});

describe('removed pages', () => {
  const removed = new Map([['wiki:it:Entropia', T0 + 5000]]);

  it('skip reports up to the removal and record later ones', () => {
    const result = plan([input(0), input(5000), input(5001)], slice({ removed }));
    expect(result.counts).toEqual({ added: 1, known: 0, skipped: 2, invalid: 0 });
    expect(times(result.put)).toEqual([[5001]]);
    expect(result.pages[0]?.visitCount).toBe(1);
  });

  it('skip reports of an alias of the removed page, and reports of a removed alias', () => {
    const aliases = new Map([['wiki:it:Entropía', 'wiki:it:Entropia']]);
    const viaAlias = input(0, { url: 'https://it.wikipedia.org/wiki/Entrop%C3%ADa' });
    expect(plan([viaAlias], slice({ aliases, removed })).counts.skipped).toBe(1);
    const aliasRemoved = new Map([['wiki:it:Entropía', T0 + 5000]]);
    expect(plan([viaAlias], slice({ aliases, removed: aliasRemoved })).counts.skipped).toBe(1);
  });
});

describe('aliases', () => {
  const aliases = new Map([
    ['wiki:it:Battiato', 'wiki:it:Franco Battiato'],
    ['wiki:it:F. Battiato', 'wiki:it:Battiato'],
  ]);

  it('resolve through chains and stop at a cycle', () => {
    expect(resolveKey('wiki:it:F. Battiato', aliases)).toBe('wiki:it:Franco Battiato');
    expect(resolveKey('wiki:it:Roma', aliases)).toBe('wiki:it:Roma');
    const cycle = new Map([
      ['a', 'b'],
      ['b', 'a'],
    ]);
    expect(resolveKey('a', cycle)).toBe('b');
  });

  it('record a visit of a redirect on its target, with the target address and title', () => {
    const result = plan(
      [
        input(0, { url: 'https://it.wikipedia.org/wiki/F._Battiato', title: 'Franco Battiato - Wikipedia', fromUrl: 'https://it.wikipedia.org/wiki/Battiato' }),
      ],
      slice({ aliases }),
    );
    expect(result.pages).toMatchObject([
      { key: 'wiki:it:Franco Battiato', url: 'https://it.wikipedia.org/wiki/Franco_Battiato', title: 'Franco Battiato - Wikipedia' },
    ]);
    // Its from was the redirect, which is the page itself.
    expect(result.put).toEqual([{ page: 'wiki:it:Franco Battiato', time: T0, how: 'link', source: 'history' }]);
  });

  it('resolve from to the target, and ignore the redirect title read from its own address', () => {
    const result = plan(
      [
        input(0, { url: CALORE, fromUrl: 'https://it.wikipedia.org/wiki/Battiato' }),
        input(0, { url: 'https://it.wikipedia.org/wiki/Battiato', title: 'Battiato' }),
      ],
      slice({ aliases }),
    );
    expect(result.put.map((v) => [v.page, v.from])).toEqual([
      ['wiki:it:Calore', 'wiki:it:Franco Battiato'],
      ['wiki:it:Franco Battiato', undefined],
    ]);
    expect(result.pages.find((p) => p.key === 'wiki:it:Franco Battiato')?.title).toBe('Franco Battiato');
  });
});
