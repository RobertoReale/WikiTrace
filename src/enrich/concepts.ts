// `concept` (BRIEF.md section 8, "Concept matching"): which Wikidata item a Treccani entry or an
// Il Post tag is, so that the three sites meet as one graph. A Treccani headword or an Il Post tag
// is looked up as a title on it.wikipedia, as given, with its first letter upper-cased, and with
// every word capitalised, redirects resolved; the first spelling that ends at an article with a
// `qid` and is not a disambiguation page wins. Nothing fuzzy: a wrong match draws a confident
// false line, a missing one only a missing line.
//
// A Treccani entry takes the `qid` of its headword, and so becomes the same subject as the
// Wikipedia articles of that item; an Il Post article keeps the `qid`s of its tags in `concepts`.
//
// What a text resolves to, "no match" included, is cached by text in `meta`, so a tag used by a
// thousand articles is asked once. It is saved after every call, so a worker the browser stops
// keeps what it learnt (PLAN.md section 2, invariant 3). The step reads only what the `treccani`
// and `ilpost` steps saved: a page they have not read yet is done with nothing to match, and
// those steps queue this one again when the title or the tags they save change (`site-page.ts`).

import { identifyKey } from '../core/keys';
import type { Facts, Job, Page } from '../core/types';
import { read, write, type ArchiveDb } from '../db/index';
import { squeeze, unique } from './nextdata';
import type { JobOutcome, Step, StepContext } from './steps';
import { isTreccaniEntry } from './treccani';
import { askQuery, emptyAnswer, MAX_URL_LENGTH, resolveTitle, WIKI_BATCH, type WikiAnswer } from './wikipedia';

/** Raised when matching changes: every page is matched again, and older cached answers are ignored. */
export const CONCEPT_VERSION = 1;

/** Treccani and Il Post write in Italian, so their texts are Italian titles. */
export const CONCEPT_HOST = 'it.wikipedia.org';

/**
 * Pages per run. An Il Post article has several tags with up to six spellings each; at most this
 * many pages keep a run to a few calls, so that it ends well within a slice of the queue.
 */
export const CONCEPT_BATCH = 16;

/** The `meta` record caching what `text` resolves to. */
export function conceptMeta(text: string): string {
  return `concept:${text}`;
}

/** A cached answer: the item, or `null` for a text that is no subject. */
interface CachedConcept {
  version: number;
  qid?: string;
}

const QID = /^Q[1-9]\d*$/;

// ---- Spellings ----

/** Characters MediaWiki never accepts in a title, and controls. */
const NOT_IN_TITLES = /[#<>[\]|{}\p{Cc}]/u;
/** The longest title MediaWiki stores, in UTF-8 bytes. */
const MAX_TITLE_BYTES = 255;

const encoder = new TextEncoder();

function askable(title: string): boolean {
  return title !== '' && !NOT_IN_TITLES.test(title) && encoder.encode(title).length <= MAX_TITLE_BYTES;
}

/** Lower-case words joined by hyphens, as an address writes a title: `dante-alighieri`. */
const SLUG = /^[\p{Ll}\p{N}]+(?:-[\p{Ll}\p{N}]+)+$/u;

function upperFirst(text: string): string {
  const first = text.codePointAt(0);
  if (first === undefined) return text;
  const head = String.fromCodePoint(first);
  return head.toUpperCase() + text.slice(head.length);
}

/** Every word capitalised and the rest in lower case: `DANTE ALIGHIERI` is `Dante Alighieri`. */
function capitalised(text: string): string {
  return text.toLowerCase().replace(/(^|[ -])(\p{Ll})/gu, (_, before: string, letter: string) => before + letter.toUpperCase());
}

/**
 * The titles a text is looked up as, in the order they are tried: as given, first letter
 * upper-cased, every word capitalised. A slug is also read as the words it stands for, after
 * the spellings of the slug itself, as the title read from an address is (`src/core/keys.ts`).
 * Titles MediaWiki would refuse are left out.
 */
export function spellings(text: string): string[] {
  const given = squeeze(text.normalize('NFC'));
  if (given === undefined) return [];
  const forms = SLUG.test(given) ? [given, given.replaceAll('-', ' ')] : [given];
  return unique(forms.flatMap((form) => [form, upperFirst(form), capitalised(form)])).filter(askable);
}

// ---- What a page is matched by ----

/** Pages the step applies to: Treccani's entries and Il Post's articles, by key. */
function matchedSite(key: string): 'treccani' | 'ilpost' | undefined {
  if (isTreccaniEntry(key)) return 'treccani';
  if (key.startsWith('ilpost:')) return 'ilpost';
  return undefined;
}

/** The headword an entry's address gives: its slug, without the work in `_(…)`. */
function slugOf(key: string): string | undefined {
  const slug = key.slice(key.lastIndexOf('/') + 1).replace(/_\(.*$/u, '');
  return slug === '' ? undefined : slug;
}

/**
 * The texts a page is matched by: an entry's headword (its slug when the page has none), an
 * article's tags. Undefined while the site's own step has not read the page; empty for a page
 * that is not there.
 */
export function conceptTexts(key: string, facts: Facts | undefined): string[] | undefined {
  if (facts === undefined || facts.version === 0) return undefined;
  if (facts.status === 'missing') return [];
  const site = matchedSite(key);
  if (site === 'ilpost') return unique(facts.tags.map((tag) => squeeze(tag)));
  if (site === 'treccani') {
    const headword = squeeze(facts.title) ?? slugOf(key);
    return headword === undefined ? [] : [headword];
  }
  return [];
}

function sameTexts(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.length === b.length && a.every((text, i) => text === b[i]);
}

// ---- The requests ----

/** The address of one call about `titles`, continued with `more` if given. */
export function conceptUrl(titles: readonly string[], more: Record<string, string> = {}): string {
  const parameters = new URLSearchParams({
    action: 'query',
    format: 'json',
    formatversion: '2',
    redirects: '1',
    prop: 'pageprops',
    ppprop: 'wikibase_item|disambiguation',
    titles: titles.join('|'),
  });
  for (const [name, value] of Object.entries(more)) parameters.set(name, value);
  return `https://${CONCEPT_HOST}/w/api.php?${parameters.toString()}`;
}

/** A text and the titles it is looked up as. */
export interface Lookup {
  text: string;
  spellings: string[];
}

function titlesOf(group: readonly Lookup[]): string[] {
  return unique(group.flatMap((lookup) => lookup.spellings));
}

/**
 * The lookups in calls of at most 50 titles whose address stays within `MAX_URL_LENGTH`, in
 * order. The spellings of one text are never split: whether the first one wins depends on the
 * others being in the same answer.
 */
export function groupLookups(lookups: readonly Lookup[]): Lookup[][] {
  const groups: Lookup[][] = [];
  let group: Lookup[] = [];
  for (const lookup of lookups) {
    const titles = titlesOf([...group, lookup]);
    if (group.length > 0 && (titles.length > WIKI_BATCH || conceptUrl(titles).length > MAX_URL_LENGTH)) {
      groups.push(group);
      group = [];
    }
    group.push(lookup);
  }
  if (group.length > 0) groups.push(group);
  return groups;
}

/**
 * What a text's spellings say in an answer: the `qid` of the first that ends at an article with
 * one and is not a disambiguation page, `null` when none does, and undefined when the answer
 * does not mention one of the spellings before a hit, which leaves the text unknown.
 */
export function matchOf(answer: WikiAnswer, titles: readonly string[]): string | null | undefined {
  for (const title of titles) {
    const page = resolveTitle(answer, title);
    if (page === undefined) return undefined;
    if (!page.missing && page.ns === 0 && !page.disambiguation && page.qid !== undefined) return page.qid;
  }
  return null;
}

// ---- The cache ----

/** The cached answers of this version for `texts`. */
async function cached(db: ArchiveDb, texts: readonly string[]): Promise<Map<string, string | null>> {
  const records = await read(db, ['meta'], (tx) => Promise.all(texts.map((text) => tx.objectStore('meta').get(conceptMeta(text)))));
  const known = new Map<string, string | null>();
  texts.forEach((text, i) => {
    const value: unknown = records[i]?.value;
    if (typeof value !== 'object' || value === null) return;
    const entry = value as Partial<Record<keyof CachedConcept, unknown>>;
    if (entry.version !== CONCEPT_VERSION) return;
    known.set(text, typeof entry.qid === 'string' && QID.test(entry.qid) ? entry.qid : null);
  });
  return known;
}

function remember(db: ArchiveDb, learnt: ReadonlyMap<string, string | null>): Promise<void> {
  if (learnt.size === 0) return Promise.resolve();
  return write(db, ['meta'], async (tx) => {
    const store = tx.objectStore('meta');
    for (const [text, qid] of learnt) {
      const value: CachedConcept = qid === null ? { version: CONCEPT_VERSION } : { version: CONCEPT_VERSION, qid };
      await store.put({ name: conceptMeta(text), value });
    }
  });
}

/** Resolves the texts not cached yet, one call at a time, caching each call's answers. */
async function resolve(texts: readonly string[], context: StepContext): Promise<Map<string, string | null>> {
  const known = await cached(context.db, texts);
  const lookups: Lookup[] = [];
  const unaskable = new Map<string, null>();
  for (const text of texts) {
    if (known.has(text)) continue;
    const titles = spellings(text);
    if (titles.length === 0) unaskable.set(text, null);
    else lookups.push({ text, spellings: titles });
  }
  await remember(context.db, unaskable);
  for (const [text] of unaskable) known.set(text, null);

  for (const group of groupLookups(lookups)) {
    context.signal.throwIfAborted();
    const titles = titlesOf(group);
    const answer = emptyAnswer();
    await askQuery((more) => conceptUrl(titles, more), context, answer);
    const learnt = new Map<string, string | null>();
    for (const { text, spellings: tried } of group) {
      const match = matchOf(answer, tried);
      if (match !== undefined) learnt.set(text, match);
    }
    await remember(context.db, learnt);
    for (const [text, match] of learnt) known.set(text, match);
  }
  return known;
}

// ---- The step ----

/** The facts with what the texts resolved to, or undefined when nothing changes. */
function matched(facts: Facts, key: string, texts: readonly string[], known: ReadonlyMap<string, string | null>): Facts | undefined {
  const qids = unique(texts.map((text) => known.get(text) ?? undefined));
  if (matchedSite(key) === 'treccani') {
    const [qid] = qids;
    if (facts.qid === qid) return undefined;
    const next: Facts = { ...facts };
    if (qid === undefined) delete next.qid;
    else next.qid = qid;
    return next;
  }
  if (sameTexts(facts.concepts, qids)) return undefined;
  return { ...facts, concepts: qids };
}

async function run(jobs: readonly Job[], context: StepContext): Promise<ReadonlyMap<string, JobOutcome>> {
  const outcomes = new Map<string, JobOutcome>();
  const mine = jobs.filter((job) => {
    if (matchedSite(job.key) !== undefined && identifyKey(job.key)?.kind === 'article') return true;
    outcomes.set(job.key, { kind: 'failed', reason: 'Not a Treccani entry or an Il Post article' });
    return false;
  });
  const stored = await read(context.db, ['facts'], (tx) => Promise.all(mine.map((job) => tx.objectStore('facts').get(job.key))));
  const textsOf = new Map(mine.map((job, i) => [job.key, conceptTexts(job.key, stored[i])]));
  const known = await resolve(unique([...textsOf.values()].flatMap((texts) => texts ?? [])), context);

  // The facts and the job in one transaction: the site's step saves the page and queues this job
  // again in one too, so either this run sees what it saved, or it finds the job done and queues
  // it again. Left to the queue, the job would be marked done after a save it never saw.
  const now = context.now();
  await write(context.db, ['facts', 'jobs'], async (tx) => {
    const store = tx.objectStore('facts');
    const finished = async (job: Job): Promise<void> => {
      outcomes.set(job.key, { kind: 'saved' });
      const stored = await tx.objectStore('jobs').get([job.key, 'concept']);
      if (stored?.state !== 'waiting') return;
      const done: Job = { ...stored, state: 'done', attempts: 0, notBefore: 0, version: CONCEPT_VERSION, doneAt: now };
      delete done.error;
      await tx.objectStore('jobs').put(done);
    };
    for (const job of mine) {
      const texts = textsOf.get(job.key);
      const current = await store.get(job.key);
      // The site's step saved the page meanwhile: the job stays waiting, at no cost, and runs
      // again on what it saved.
      if (!sameTexts(texts, conceptTexts(job.key, current))) {
        outcomes.set(job.key, { kind: 'saved' });
        continue;
      }
      if (texts === undefined || current === undefined) {
        // Not read yet: its own step queues this one again once it is.
        await finished(job);
        continue;
      }
      if (texts.some((text) => !known.has(text))) {
        outcomes.set(job.key, { kind: 'retry', reason: 'Wikipedia did not mention every spelling' });
        continue;
      }
      const next = matched(current, job.key, texts, known);
      if (next !== undefined) await store.put(next);
      await finished(job);
    }
  });
  return outcomes;
}

/** Treccani's entries and Il Post's articles, matched on it.wikipedia. */
function host(page: Page): string | undefined {
  if (page.kind !== 'article') return undefined;
  if ((page.site === 'treccani' && isTreccaniEntry(page.key)) || page.site === 'ilpost') return CONCEPT_HOST;
  return undefined;
}

export const concept: Step = { step: 'concept', version: CONCEPT_VERSION, batch: CONCEPT_BATCH, host, run };
