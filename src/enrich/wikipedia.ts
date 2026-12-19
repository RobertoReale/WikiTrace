// `wiki-meta` (BRIEF.md section 8): what Wikipedia says about the visited pages of one language
// edition, 50 titles per call. It gives each page its canonical title, namespace, Wikidata id,
// description and raw topics, and the redirects into it as title hashes. A title that redirects
// becomes an alias of its target, whose page takes its visits (`mergePages`); a namespace other
// than 0 makes the page `other`; a title that does not exist is recorded as missing, for good.

import { titleHash } from '../core/hash';
import { identifyPage } from '../core/keys';
import type { Facts, Job, Page } from '../core/types';
import { write } from '../db/index';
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
      into.pages.set(title, { title, ns: 0, missing: true, rawTopics: {}, redirects: [] });
    }
  }
  const pages: unknown = query['pages'];
  // Version 1 of the format keys pages by id; version 2 lists them.
  const list = Array.isArray(pages) ? records(pages) : isRecord(pages) ? Object.values(pages).filter(isRecord) : [];
  for (const entry of list) {
    const title = text(entry['title']);
    if (title === undefined) continue;
    const page = into.pages.get(title) ?? { title, ns: 0, missing: false, rawTopics: {}, redirects: [] };
    if (typeof entry['ns'] === 'number') page.ns = entry['ns'];
    if (flag(entry, 'missing') || flag(entry, 'invalid')) page.missing = true;
    const props = isRecord(entry['pageprops']) ? entry['pageprops'] : {};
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

  const next = reply['continue'];
  if (!isRecord(next)) return undefined;
  const parameters: Record<string, string> = {};
  for (const [name, value] of Object.entries(next)) {
    if (typeof value === 'string' || typeof value === 'number') parameters[name] = String(value);
  }
  return parameters;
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
async function ask(host: string, titles: readonly string[], context: StepContext, into: WikiAnswer): Promise<void> {
  let more: Record<string, string> | undefined = {};
  for (let calls = 0; more !== undefined; calls++) {
    if (calls > MAX_CONTINUATIONS) throw new UnreadableAnswer('Wikipedia kept continuing its answer');
    const result = await context.request({ url: queryUrl(host, titles, more) });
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

function emptyFacts(key: string): Facts {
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
    version: WIKI_META_VERSION,
  };
}

/** The page's title and the redirects into it, hashed, sorted and without repeats. */
function titleHashesOf(lang: string, titles: readonly string[]): Float64Array {
  const hashes = [...new Set(titles.map((title) => titleHash(lang, title)))].sort((a, b) => a - b);
  return Float64Array.from(hashes);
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
      await facts.put(factsOf(await facts.get(target), target, lang, page, asked, now));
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
