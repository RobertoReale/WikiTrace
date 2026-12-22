// `wiki-meta` (BRIEF.md section 8): what Wikipedia says about the visited pages of one language
// edition, 50 titles per call. It gives each page its canonical title, namespace, Wikidata id,
// description and raw topics, and the redirects into it as title hashes. A title that redirects
// becomes an alias of its target, whose page takes its visits (`mergePages`); a namespace other
// than 0 makes the page `other`; a title that does not exist is recorded as missing, for good.
//
// `wiki-links`: the titles each visited article links to, as `linkHashes`, one article at a time
// through `prop=links` continued. Long articles take several calls; where the fetch stands is
// saved after each, so a worker the browser stops goes on from there (PLAN.md section 2,
// invariant 3). A link matches a page when its hash is among the page's `titleHashes`, which
// hold the redirects into it, so a link written through a redirect matches too (`linksTo`).

import { sortedHashes, titleHash } from '../core/hash';
import { identifyPage } from '../core/keys';
import { ownTopic } from '../core/topics';
import type { Facts, Job, Page } from '../core/types';
import { read, write, type ArchiveDb } from '../db/index';
import { mergePages } from '../db/record';
import type { JobOutcome, Step, StepContext } from './steps';

/** Raised when the step learns more from the same answers, so that every page is asked again. */
export const WIKI_META_VERSION = 1;

/** Titles per call: the API's limit for a client without the `apihighlimits` right. */
export const WIKI_BATCH = 50;

/**
 * The longest address sent. A batch whose titles would make it longer is split: long titles,
 * percent-encoded, can exceed what the servers take in one line.
 */
export const MAX_URL_LENGTH = 7_000;

/** How many continued calls one batch may take before its answer counts as unreadable. */
const MAX_CONTINUATIONS = 20;

const TOPIC_TAG = 'classification.prediction.articletopic/';

/** `weighted_tags` weights run from 1 to 1000; a tag without one weighs 1. */
const TAG_SCALE = 1000;

// ---- The answer ----

/** One page of the answer, with its continued parts put together. */
export interface WikiPageInfo {
  title: string;
  ns: number;
  /** The title does not exist, is not a valid title, or belongs to another wiki. */
  missing: boolean;
  /** A disambiguation page: it lists several subjects, so it is none of them (`concept`). */
  disambiguation: boolean;
  qid?: string;
  description?: string;
  /** Upstream topic name to score from 0 to 1; empty when `cirrusdoc` has none or is absent. */
  rawTopics: Record<string, number>;
  /** Titles in namespace 0 that redirect here. */
  redirects: string[];
}

/** What a series of `action=query` answers says about a batch of titles. */
export interface WikiAnswer {
  /** Title as asked to title as MediaWiki writes it. */
  normalized: Map<string, string>;
  /** Title of a redirect to the title it leads to. */
  redirects: Map<string, string>;
  /** By title. */
  pages: Map<string, WikiPageInfo>;
}

export function emptyAnswer(): WikiAnswer {
  return { normalized: new Map(), redirects: new Map(), pages: new Map() };
}

/** An answer that does not have the shape of the API's: the batch is tried again later. */
export class UnreadableAnswer extends Error {
  override readonly name = 'UnreadableAnswer';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/** A flag in either of the API's formats: `true` in version 2, an empty string in version 1. */
function flag(record: Record<string, unknown>, name: string): boolean {
  return name in record && record[name] !== false;
}

/**
 * Article topics from `weighted_tags`, as `classification.prediction.articletopic/<name>|<weight>`.
 * Every other tag is skipped; a topic named twice keeps its best score.
 */
export function parseTopics(tags: unknown): Record<string, number> {
  const topics: Record<string, number> = {};
  if (!Array.isArray(tags)) return topics;
  for (const tag of tags) {
    if (typeof tag !== 'string' || !tag.startsWith(TOPIC_TAG)) continue;
    const rest = tag.slice(TOPIC_TAG.length);
    const bar = rest.lastIndexOf('|');
    const name = (bar < 0 ? rest : rest.slice(0, bar)).trim();
    const weight = bar < 0 ? 1 : Number(rest.slice(bar + 1));
    if (name === '' || !Number.isFinite(weight) || weight <= 0) continue;
    const score = Math.min(weight, TAG_SCALE) / TAG_SCALE;
    topics[name] = Math.max(topics[name] ?? 0, score);
  }
  return topics;
}

function topicsOf(cirrusdoc: unknown): Record<string, number> {
  const topics: Record<string, number> = {};
  for (const doc of records(cirrusdoc)) {
    const source = isRecord(doc['source']) ? doc['source'] : {};
    for (const [name, score] of Object.entries(parseTopics(source['weighted_tags']))) {
      topics[name] = Math.max(topics[name] ?? 0, score);
    }
  }
  return topics;
}

const QID = /^Q[1-9]\d*$/;

/**
 * Adds one answer to what earlier parts of the same batch said. Throws `UnreadableAnswer` for
 * an error or anything without `query`. Returns the answer's `continue`, if it has one.
 */
export function readAnswer(body: string, into: WikiAnswer): Record<string, string> | undefined {
  const { query, next } = readQuery(body);
  for (const pair of records(query['normalized'])) {
    const from = text(pair['from']);
    const to = text(pair['to']);
    if (from !== undefined && to !== undefined) into.normalized.set(from, to);
  }
  for (const pair of records(query['redirects'])) {
    const from = text(pair['from']);
    const to = text(pair['to']);
    if (from !== undefined && to !== undefined) into.redirects.set(from, to);
  }
  // Titles of another wiki (`en:Rome` asked of it.wikipedia) are not pages here.
  for (const entry of records(query['interwiki'])) {
    const title = text(entry['title']);
    if (title !== undefined && !into.pages.has(title)) {
      into.pages.set(title, { title, ns: 0, missing: true, disambiguation: false, rawTopics: {}, redirects: [] });
    }
  }
  for (const entry of pagesOf(query)) {
    const title = text(entry['title']);
    if (title === undefined) continue;
    const page = into.pages.get(title) ?? { title, ns: 0, missing: false, disambiguation: false, rawTopics: {}, redirects: [] };
    if (typeof entry['ns'] === 'number') page.ns = entry['ns'];
    if (flag(entry, 'missing') || flag(entry, 'invalid')) page.missing = true;
    const props = isRecord(entry['pageprops']) ? entry['pageprops'] : {};
    if (flag(props, 'disambiguation')) page.disambiguation = true;
    const qid = text(props['wikibase_item']);
    if (qid !== undefined && QID.test(qid)) page.qid = qid;
    const description = text(entry['description']);
    if (description !== undefined) page.description = description;
    // A page without `cirrusdoc`, or with an empty one, simply has no topics yet.
    Object.assign(page.rawTopics, topicsOf(entry['cirrusdoc']));
    for (const redirect of records(entry['redirects'])) {
      const from = text(redirect['title']);
      const ns = typeof redirect['ns'] === 'number' ? redirect['ns'] : 0;
      if (from !== undefined && ns === 0 && !page.redirects.includes(from)) page.redirects.push(from);
    }
    into.pages.set(title, page);
  }
  return next;
}

/** The pages of an answer: version 1 of the format keys them by id, version 2 lists them. */
function pagesOf(query: Record<string, unknown>): Record<string, unknown>[] {
  const pages: unknown = query['pages'];
  return Array.isArray(pages) ? records(pages) : isRecord(pages) ? Object.values(pages).filter(isRecord) : [];
}

/**
 * The `query` of an `action=query` answer and its `continue`, if any. Throws `UnreadableAnswer`
 * for an answer that is not JSON, carries an error or has no `query`.
 */
function readQuery(body: string): { query: Record<string, unknown>; next: Record<string, string> | undefined } {
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new UnreadableAnswer('Wikipedia did not answer with JSON');
  }
  if (!isRecord(reply)) throw new UnreadableAnswer('Wikipedia answered with something other than an object');
  if (isRecord(reply['error'])) {
    throw new UnreadableAnswer(`Wikipedia answered with the error "${text(reply['error']['code']) ?? 'unknown'}"`);
  }
  const query = reply['query'];
  if (!isRecord(query)) throw new UnreadableAnswer('Wikipedia answered without a query');
  const more = reply['continue'];
  if (!isRecord(more)) return { query, next: undefined };
  const next: Record<string, string> = {};
  for (const [name, value] of Object.entries(more)) {
    if (typeof value === 'string' || typeof value === 'number') next[name] = String(value);
  }
  return { query, next };
}

/**
 * The page a title ends at: as MediaWiki writes it, then through its redirects. Undefined when
 * the answer does not mention it.
 */
export function resolveTitle(answer: WikiAnswer, title: string): WikiPageInfo | undefined {
  let current = answer.normalized.get(title) ?? title;
  const seen = new Set<string>();
  for (let next = answer.redirects.get(current); next !== undefined && !seen.has(current); next = answer.redirects.get(current)) {
    seen.add(current);
    current = next;
  }
  return answer.pages.get(current);
}

// ---- The requests ----

/** The address of one call about `titles`, continued with `more` if given. */
export function queryUrl(host: string, titles: readonly string[], more: Record<string, string> = {}): string {
  const parameters = new URLSearchParams({
    action: 'query',
    format: 'json',
    formatversion: '2',
    redirects: '1',
    prop: 'cirrusdoc|pageprops|description|redirects',
    cdincludes: 'weighted_tags',
    ppprop: 'wikibase_item',
    rdprop: 'title',
    rdnamespace: '0',
    rdlimit: 'max',
    titles: titles.join('|'),
  });
  for (const [name, value] of Object.entries(more)) parameters.set(name, value);
  return `https://${host}/w/api.php?${parameters.toString()}`;
}

/** The titles in groups whose address stays within `MAX_URL_LENGTH`, in order. */
export function groupTitles(host: string, titles: readonly string[]): string[][] {
  const groups: string[][] = [];
  let group: string[] = [];
  for (const title of titles) {
    if (group.length > 0 && queryUrl(host, [...group, title]).length > MAX_URL_LENGTH) {
      groups.push(group);
      group = [];
    }
    group.push(title);
  }
  if (group.length > 0) groups.push(group);
  return groups;
}

/** Asks about `titles`, following `continue` until the answer is complete. */
function ask(host: string, titles: readonly string[], context: StepContext, into: WikiAnswer): Promise<void> {
  return askQuery((more) => queryUrl(host, titles, more), context, into);
}

/**
 * Sends the `action=query` call `urlOf` makes, then its continuations, until the answer is
 * complete, putting every part into `into`.
 */
export async function askQuery(urlOf: (more: Record<string, string>) => string, context: StepContext, into: WikiAnswer): Promise<void> {
  let more: Record<string, string> | undefined = {};
  for (let calls = 0; more !== undefined; calls++) {
    if (calls > MAX_CONTINUATIONS) throw new UnreadableAnswer('Wikipedia kept continuing its answer');
    const result = await context.request({ url: urlOf(more) });
    if (result.kind !== 'ok') throw new Error(result.reason);
    const next = readAnswer(result.text, into);
    if (next !== undefined && JSON.stringify(next) === JSON.stringify(more)) {
      throw new UnreadableAnswer('Wikipedia continued its answer from where it began');
    }
    more = next;
  }
}

// ---- The step ----

/** The edition a job asks, from its host (`it.wikipedia.org`). */
function langOf(host: string): string {
  return host.slice(0, host.indexOf('.'));
}

/** The title in a Wikipedia key, `wiki:<lang>:<Title>`. */
export function titleOfKey(key: string, lang: string): string | undefined {
  const prefix = `wiki:${lang}:`;
  return key.startsWith(prefix) ? key.slice(prefix.length) : undefined;
}

/** The key of a title on `lang`, as an address of it gives it. */
export function keyOfTitle(lang: string, title: string): string {
  const address = `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title.replaceAll(' ', '_'))}`;
  return identifyPage(address)?.key ?? `wiki:${lang}:${title}`;
}

/**
 * Titles the API would read as something else: `|` separates titles, and a title must not be
 * empty. They are recorded as missing without asking.
 */
function askable(title: string): boolean {
  return title.trim() !== '' && !title.includes('|');
}

/**
 * Facts no step has written yet. `version` belongs to the step that reads the page itself
 * (`wiki-meta`, `treccani`, `ilpost`), 0 until it has run.
 */
export function emptyFacts(key: string): Facts {
  return {
    key,
    rawTopics: {},
    categories: [],
    tags: [],
    concepts: [],
    linkHashes: new Float64Array(),
    titleHashes: new Float64Array(),
    status: 'partial',
    fetchedAt: 0,
    version: 0,
  };
}

/** The page's title and the redirects into it, hashed, sorted and without repeats. */
function titleHashesOf(lang: string, titles: readonly string[]): Float64Array {
  return sortedHashes(titles.map((title) => titleHash(lang, title)));
}

/** What `wiki-meta` learnt, on top of what the other steps saved about the page. */
function factsOf(stored: Facts | undefined, key: string, lang: string, page: WikiPageInfo | undefined, asked: readonly string[], now: number): Facts {
  // The other steps' fields stay; this step's are replaced.
  const facts: Facts = { ...emptyFacts(key), ...stored, key, fetchedAt: now, version: WIKI_META_VERSION };
  delete facts.qid;
  delete facts.description;
  if (page === undefined || page.missing) {
    return { ...facts, rawTopics: {}, titleHashes: new Float64Array(), status: 'missing' };
  }
  if (page.qid !== undefined) facts.qid = page.qid;
  if (page.description !== undefined) facts.description = page.description;
  facts.rawTopics = { ...page.rawTopics };
  // The titles asked are redirects into the page too, even past the API's limit of redirects listed.
  facts.titleHashes = titleHashesOf(lang, [page.title, ...page.redirects, ...(page.ns === 0 ? asked : [])]);
  if (facts.status !== 'done') facts.status = 'partial';
  return facts;
}

/** One job's answer: the page it ended at, or undefined for a title that cannot be asked. */
interface Learnt {
  job: Job;
  page: WikiPageInfo | undefined;
  /** The title in the job's key. */
  asked: string;
  /** The key of the page the title ends at; the job's own for a missing title. */
  target: string;
}

/**
 * Saves what a batch learnt. A title that redirects, or that MediaWiki writes otherwise, makes the
 * job's key an alias of the page's own: its visits move there first, and its facts are dropped.
 * The page it moved to is marked as looked up, so it is not asked again. The facts and jobs of the
 * whole batch are one transaction, and `pages` is written only for a page that turns `other`:
 * every write to `pages` makes the dashboard count the archive again, which must not happen 50
 * times a second during an import.
 */
async function save(learnt: readonly Learnt[], lang: string, context: StepContext): Promise<void> {
  const { db } = context;
  const now = context.now();
  for (const { job, target } of learnt) {
    context.signal.throwIfAborted();
    if (target !== job.key) await mergePages(db, job.key, target);
  }
  const byTarget = new Map<string, Learnt[]>();
  for (const item of learnt) byTarget.set(item.target, [...(byTarget.get(item.target) ?? []), item]);

  await write(db, ['facts', 'jobs'], async (tx) => {
    const facts = tx.objectStore('facts');
    const jobs = tx.objectStore('jobs');
    for (const [target, items] of byTarget) {
      const page = items[0]?.page;
      const asked = items.map((item) => item.asked);
      const saved = factsOf(await facts.get(target), target, lang, page, asked, now);
      await facts.put(saved);
      // A page whose topics give none needs `topic-fallback`, which may have run before this step did.
      if (saved.status !== 'missing' && ownTopic(saved.rawTopics) === undefined) {
        const fallback = await jobs.get([target, 'topic-fallback']);
        if (fallback !== undefined && fallback.state !== 'waiting') {
          const again: Job = { ...fallback, state: 'waiting', attempts: 0, notBefore: 0 };
          delete again.error;
          await jobs.put(again);
        }
      }
      const aliases = items.filter((item) => item.job.key !== target);
      for (const { job } of aliases) await facts.delete(job.key);
      const [first] = aliases;
      if (first === undefined) continue;
      const current = await jobs.get([target, 'wiki-meta']);
      if (current === undefined || current.state === 'waiting') {
        const done: Job = {
          key: target,
          step: 'wiki-meta',
          state: 'done',
          attempts: 0,
          notBefore: 0,
          host: first.job.host,
          lastVisit: current?.lastVisit ?? first.job.lastVisit,
          version: WIKI_META_VERSION,
          doneAt: now,
        };
        await jobs.put(done);
      }
    }
  });

  // The wiki's namespace is authoritative over what the address suggested (BRIEF.md section 6).
  const other = [...byTarget].flatMap(([target, items]) => {
    const page = items[0]?.page;
    return page !== undefined && !page.missing && page.ns !== 0 ? [target] : [];
  });
  if (other.length === 0) return;
  await write(db, ['pages'], async (tx) => {
    const pages = tx.objectStore('pages');
    for (const target of other) {
      const stored = await pages.get(target);
      if (stored !== undefined && stored.kind !== 'other') await pages.put({ ...stored, kind: 'other' });
    }
  });
}

async function run(jobs: readonly Job[], context: StepContext): Promise<ReadonlyMap<string, JobOutcome>> {
  const outcomes = new Map<string, JobOutcome>();
  const host = jobs[0]?.host;
  if (host === undefined) return outcomes;
  const lang = langOf(host);

  const asked = new Map<string, string>();
  for (const job of jobs) {
    const title = titleOfKey(job.key, lang);
    if (title === undefined) outcomes.set(job.key, { kind: 'failed', reason: 'Not a page of this edition of Wikipedia' });
    else asked.set(job.key, title);
  }
  const titles = [...new Set([...asked.values()].filter(askable))];
  const answer = emptyAnswer();
  for (const group of groupTitles(host, titles)) await ask(host, group, context, answer);

  const learnt: Learnt[] = [];
  for (const job of jobs) {
    const title = asked.get(job.key);
    if (title === undefined) continue;
    const page = askable(title) ? resolveTitle(answer, title) : undefined;
    if (page === undefined && askable(title)) {
      outcomes.set(job.key, { kind: 'retry', reason: 'Wikipedia did not mention the page' });
      continue;
    }
    const target = page !== undefined && !page.missing ? keyOfTitle(lang, page.title) : job.key;
    learnt.push({ job, page, asked: title, target });
  }
  await save(learnt, lang, context);
  for (const { job } of learnt) outcomes.set(job.key, { kind: 'done' });
  return outcomes;
}

/** Wikipedia's articles; pages that are not (talk, special, an edit form) are not asked about. */
function host(page: Page): string | undefined {
  if (page.site !== 'wikipedia' || page.kind !== 'article' || page.lang === undefined) return undefined;
  return `${page.lang}.wikipedia.org`;
}

export const wikiMeta: Step = { step: 'wiki-meta', version: WIKI_META_VERSION, batch: WIKI_BATCH, host, run };

// ---- wiki-links ----

/** Raised when the step learns more from the same answers, so that every page is asked again. */
export const WIKI_LINKS_VERSION = 1;

/**
 * Calls one try may make for one article, 500 links each. An article with more ends the try
 * as a retry; its position is saved, so the next try goes on from there.
 */
export const MAX_LINK_CALLS = 100;

/** The address of one call for the links of `title`, continued with `more` if given. */
export function linksUrl(host: string, title: string, more: Record<string, string> = {}): string {
  const parameters = new URLSearchParams({
    action: 'query',
    format: 'json',
    formatversion: '2',
    redirects: '1',
    prop: 'links',
    plnamespace: '0',
    pllimit: 'max',
    titles: title,
  });
  for (const [name, value] of Object.entries(more)) parameters.set(name, value);
  return `https://${host}/w/api.php?${parameters.toString()}`;
}

/**
 * The titles in namespace 0 one answer of `prop=links` lists, as written in the article, so
 * possibly redirects, and the answer's `continue`. A missing page simply lists none.
 */
export function readLinks(body: string): { links: string[]; next: Record<string, string> | undefined } {
  const { query, next } = readQuery(body);
  const links: string[] = [];
  for (const entry of pagesOf(query)) {
    for (const link of records(entry['links'])) {
      const title = text(link['title']);
      const ns = typeof link['ns'] === 'number' ? link['ns'] : 0;
      if (title !== undefined && ns === 0) links.push(title);
    }
  }
  return { links, next };
}

/**
 * Saves where the fetch of a page's links stands: the links read so far and where the next call
 * starts, or, once `next` is undefined, the complete list in `linkHashes`, which keeps the last
 * complete list until then. Returns false, saving nothing, for a key that has become an alias
 * since the job was picked: its page's own job fetches the links.
 */
function saveLinks(db: ArchiveDb, key: string, hashes: Float64Array, next: Record<string, string> | undefined, now: number): Promise<boolean> {
  return write(db, ['facts', 'aliases'], async (tx) => {
    if ((await tx.objectStore('aliases').get(key)) !== undefined) return false;
    const store = tx.objectStore('facts');
    // The other steps' fields stay.
    const facts: Facts = { ...emptyFacts(key), ...(await store.get(key)), key, fetchedAt: now };
    if (next === undefined) {
      facts.linkHashes = hashes;
      delete facts.linksCursor;
    } else {
      facts.linksCursor = { version: WIKI_LINKS_VERSION, next, hashes };
    }
    await store.put(facts);
    return true;
  });
}

/**
 * Fetches the links of one article, from where an earlier try stopped if one did, saving after
 * every call. Throws, as `wiki-meta` does, for an answer that cannot be used.
 */
async function fetchLinks(job: Job, context: StepContext): Promise<JobOutcome> {
  const lang = langOf(job.host);
  const title = titleOfKey(job.key, lang);
  if (title === undefined) return { kind: 'failed', reason: 'Not a page of this edition of Wikipedia' };
  if (!askable(title)) {
    await saveLinks(context.db, job.key, new Float64Array(), undefined, context.now());
    return { kind: 'done' };
  }
  const stored = await read(context.db, ['facts'], (tx) => tx.objectStore('facts').get(job.key));
  const cursor = stored?.linksCursor?.version === WIKI_LINKS_VERSION ? stored.linksCursor : undefined;
  let hashes = cursor?.hashes ?? new Float64Array();
  let more: Record<string, string> | undefined = cursor?.next ?? {};
  for (let calls = 0; more !== undefined; calls++) {
    if (calls >= MAX_LINK_CALLS) return { kind: 'retry', reason: 'The article has more links than one try reads' };
    context.signal.throwIfAborted();
    const result = await context.request({ url: linksUrl(job.host, title, more) });
    if (result.kind !== 'ok') throw new Error(result.reason);
    const { links, next } = readLinks(result.text);
    if (next !== undefined && JSON.stringify(next) === JSON.stringify(more)) {
      throw new UnreadableAnswer('Wikipedia continued its answer from where it began');
    }
    hashes = sortedHashes([...hashes, ...links.map((link) => titleHash(lang, link))]);
    if (!(await saveLinks(context.db, job.key, hashes, next, context.now()))) break;
    more = next;
  }
  return { kind: 'done' };
}

/** One article at a time: the API gives at most 500 links per call over all the titles asked. */
async function runLinks(jobs: readonly Job[], context: StepContext): Promise<ReadonlyMap<string, JobOutcome>> {
  const outcomes = new Map<string, JobOutcome>();
  for (const job of jobs) outcomes.set(job.key, await fetchLinks(job, context));
  return outcomes;
}

export const wikiLinks: Step = { step: 'wiki-links', version: WIKI_LINKS_VERSION, host, run: runLinks };
