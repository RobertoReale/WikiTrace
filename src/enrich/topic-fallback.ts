// `topic-fallback` (BRIEF.md sections 8 and 9): raw topics for the Wikipedia articles whose own
// give no topic, as `it:Dante Alighieri` has none while `en:Dante Alighieri` has some. In order,
// until one gives topics:
//
//   1. Wikidata's sitelinks, on www.wikidata.org: which English article is the page's item;
//   2. that English article's topics, on en.wikipedia.org (`cirrusdoc`, as `wiki-meta` reads them);
//   3. Wikimedia's per-page topic model, on api.wikimedia.org, asked about the page itself.
//
// A page with topics that give none, a biography's `Biography` and a region, takes the English
// article's only when they decide, added to its own; the model is not asked about it, as it
// gives a biography no more than `Biography` either.
//
// The topics found go into the page's `rawTopics`, where the choice of a topic reads them
// (src/core/topics.ts). Only titles and Wikidata ids of visited pages are sent (PLAN.md section
// 2, invariants 8 and 9).
//
// The queue gives each host a lane that asks only that host (src/background/queue.ts), so a job
// moves to the lane of the host its next stage asks: it starts on the page's own Wikipedia lane,
// after `wiki-meta`, where a page that has topics is done without a request. Where it stands is
// worked out each time from what is saved, never kept in the job: the queue's plan may put a
// waiting job back on the page's own lane, and the job then moves on again at no cost. What the
// first two stages learn is cached by item in `meta`, so a worker the browser stops keeps it
// (invariant 3), and pages of one item in several languages ask once.

import { ownTopic } from '../core/topics';
import type { Facts, Job, Page } from '../core/types';
import { read, write, type ArchiveDb } from '../db/index';
import type { JobOutcome, Step, StepContext } from './steps';
import { askQuery, emptyAnswer, groupTitles, resolveTitle, UnreadableAnswer, WIKI_BATCH } from './wikipedia';

/** Raised when the fallback learns more: every page is looked at again, older caches ignored. */
export const TOPIC_FALLBACK_VERSION = 2;

export const WIKIDATA_HOST = 'www.wikidata.org';
export const ENGLISH_HOST = 'en.wikipedia.org';
export const MODEL_HOST = 'api.wikimedia.org';

/** Wikimedia's per-page topic model (BRIEF.md section 3). */
export const MODEL_URL = `https://${MODEL_HOST}/service/lw/inference/v1/models/outlink-topic-model:predict`;

/**
 * Model calls per run: one call per page, so a run of a full batch would take a minute at the
 * host's spacing. The other jobs of the run wait, untouched, for the next.
 */
export const MODEL_PER_RUN = 4;

const STEP = 'topic-fallback';

/** The `meta` record of what the fallback learnt about a Wikidata item. */
export function fallbackMeta(qid: string): string {
  return `topic-fallback:${qid}`;
}

/** What the first two stages learnt about an item. */
export interface ItemRecord {
  version: number;
  /** The English article's title; `null` when the item has none. Undefined until asked. */
  english?: string | null;
  /** The English article's raw topics, empty when it has none. Undefined until asked. */
  topics?: Record<string, number>;
}

const QID = /^Q[1-9]\d*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function scores(value: unknown): Record<string, number> | undefined {
  if (!isRecord(value)) return undefined;
  const topics: Record<string, number> = {};
  for (const [name, score] of Object.entries(value)) {
    if (typeof score === 'number' && Number.isFinite(score) && score > 0) topics[name] = Math.min(score, 1);
  }
  return topics;
}

/** A stored record of this version, or undefined. */
export function parseItemRecord(value: unknown): ItemRecord | undefined {
  if (!isRecord(value) || value['version'] !== TOPIC_FALLBACK_VERSION) return undefined;
  const record: ItemRecord = { version: TOPIC_FALLBACK_VERSION };
  const english = value['english'];
  if (english === null || (typeof english === 'string' && english !== '')) record.english = english;
  const topics = scores(value['topics']);
  if (typeof record.english === 'string' && topics !== undefined) record.topics = topics;
  return record;
}

// ---- Where a page stands ----

type Stage = 'sitelinks' | 'english' | 'model';

const HOST_OF: Record<Stage, string> = { sitelinks: WIKIDATA_HOST, english: ENGLISH_HOST, model: MODEL_HOST };

export type FallbackPlan =
  /** Nothing to learn: the page has topics, is missing, or `wiki-meta` has not read it yet. */
  | { kind: 'finish' }
  /** The English article's topics, to be saved as the page's. */
  | { kind: 'adopt'; topics: Record<string, number> }
  | { kind: 'ask'; stage: Stage; host: string };

/** The language and title of a Wikipedia key, `wiki:<lang>:<Title>`. */
export function wikiPage(key: string): { lang: string; title: string } | undefined {
  const match = /^wiki:([a-z][a-z0-9-]*):(.+)$/u.exec(key);
  return match?.[1] === undefined || match[2] === undefined ? undefined : { lang: match[1], title: match[2] };
}

function ask(stage: Stage): FallbackPlan {
  return { kind: 'ask', stage, host: HOST_OF[stage] };
}

/**
 * What a page needs next, from its facts and its item's record. A page `wiki-meta` has not read
 * is finished with nothing: `wiki-meta` queues this step again when it saves a page without
 * topics.
 */
export function planOf(key: string, facts: Facts | undefined, items: ReadonlyMap<string, ItemRecord>): FallbackPlan {
  const page = wikiPage(key);
  if (page === undefined || facts === undefined || facts.version === 0 || facts.status === 'missing') return { kind: 'finish' };
  if (ownTopic(facts.rawTopics) !== undefined) return { kind: 'finish' };
  // Topics that give none, such as a biography's (`Biography` and a region), are kept: only a
  // topic that decides is added to them.
  const hasOwn = Object.keys(facts.rawTopics).length > 0;
  // An English page is its own English article: its topics are already known to be missing.
  if (page.lang !== 'en' && facts.qid !== undefined && QID.test(facts.qid)) {
    const item = items.get(facts.qid);
    if (item?.english === undefined) return ask('sitelinks');
    if (item.english !== null) {
      if (item.topics === undefined) return ask('english');
      if (hasOwn ? ownTopic(item.topics) !== undefined : Object.keys(item.topics).length > 0) return { kind: 'adopt', topics: item.topics };
    }
  }
  // Wikimedia's model gives a biography no more than its own topics did.
  return hasOwn ? { kind: 'finish' } : ask('model');
}

/** Topics adopted from another article, on top of the page's own: the higher score of each. */
export function withAdopted(own: Readonly<Record<string, number>>, adopted: Readonly<Record<string, number>>): Record<string, number> {
  const merged: Record<string, number> = { ...own };
  for (const [name, score] of Object.entries(adopted)) merged[name] = Math.max(merged[name] ?? 0, score);
  return merged;
}

// ---- Reading and saving ----

async function readFacts(db: ArchiveDb, keys: readonly string[]): Promise<Map<string, Facts | undefined>> {
  const stored = await read(db, ['facts'], (tx) => Promise.all(keys.map((key) => tx.objectStore('facts').get(key))));
  return new Map(keys.map((key, i) => [key, stored[i]]));
}

async function readItems(db: ArchiveDb, facts: Iterable<Facts | undefined>): Promise<Map<string, ItemRecord>> {
  const qids = [...new Set([...facts].flatMap((record) => (record?.qid !== undefined && QID.test(record.qid) ? [record.qid] : [])))];
  const stored = await read(db, ['meta'], (tx) => Promise.all(qids.map((qid) => tx.objectStore('meta').get(fallbackMeta(qid)))));
  const items = new Map<string, ItemRecord>();
  qids.forEach((qid, i) => {
    const record = parseItemRecord(stored[i]?.value);
    if (record !== undefined) items.set(qid, record);
  });
  return items;
}

/** Adds what was learnt to the items' records, saved before anything else is asked. */
function remember(db: ArchiveDb, learnt: ReadonlyMap<string, Omit<ItemRecord, 'version'>>): Promise<void> {
  if (learnt.size === 0) return Promise.resolve();
  return write(db, ['meta'], async (tx) => {
    const store = tx.objectStore('meta');
    for (const [qid, fields] of learnt) {
      const stored = parseItemRecord((await store.get(fallbackMeta(qid)))?.value) ?? { version: TOPIC_FALLBACK_VERSION };
      const next: ItemRecord = { ...stored, ...fields };
      // Topics belong to one English title: a new title drops those of the old one.
      if (fields.english !== undefined && fields.english !== stored.english && fields.topics === undefined) delete next.topics;
      await store.put({ name: fallbackMeta(qid), value: next });
    }
  });
}

// ---- Stage 1: Wikidata's sitelinks ----

/** The address of one call about `qids`' English articles. */
export function sitelinksUrl(qids: readonly string[]): string {
  const parameters = new URLSearchParams({
    action: 'wbgetentities',
    format: 'json',
    formatversion: '2',
    props: 'sitelinks',
    sitefilter: 'enwiki',
    ids: qids.join('|'),
  });
  return `https://${WIKIDATA_HOST}/w/api.php?${parameters.toString()}`;
}

/**
 * The English title of each item the answer mentions, `null` for an item without one or that
 * does not exist. An item merged into another answers under the other's id, saying so in
 * `redirects`. Throws `UnreadableAnswer` for an error or anything without `entities`.
 */
export function readSitelinks(body: string, asked: readonly string[]): Map<string, string | null> {
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new UnreadableAnswer('Wikidata did not answer in JSON');
  }
  if (!isRecord(reply) || reply['error'] !== undefined || !isRecord(reply['entities'])) {
    throw new UnreadableAnswer('Wikidata answered with an error');
  }
  const entities = Object.values(reply['entities']).filter(isRecord);
  const found = new Map<string, string | null>();
  for (const qid of asked) {
    const entity = entities.find((candidate) => candidate['id'] === qid || (isRecord(candidate['redirects']) && candidate['redirects']['from'] === qid));
    if (entity === undefined) continue;
    const link = isRecord(entity['sitelinks']) ? entity['sitelinks']['enwiki'] : undefined;
    const title = isRecord(link) && typeof link['title'] === 'string' && link['title'] !== '' ? link['title'] : null;
    found.set(qid, entity['missing'] !== undefined ? null : title);
  }
  return found;
}

async function askSitelinks(qids: readonly string[], context: StepContext): Promise<void> {
  if (qids.length === 0) return;
  const result = await context.request({ url: sitelinksUrl(qids) });
  if (result.kind !== 'ok') throw new Error(result.reason);
  const found = readSitelinks(result.text, qids);
  await remember(context.db, new Map([...found].map(([qid, english]) => [qid, { english }])));
}

// ---- Stage 2: the English article ----

/** The address of one call about English titles' topics, continued with `more` if given. */
export function englishUrl(titles: readonly string[], more: Record<string, string> = {}): string {
  const parameters = new URLSearchParams({
    action: 'query',
    format: 'json',
    formatversion: '2',
    redirects: '1',
    prop: 'cirrusdoc',
    cdincludes: 'weighted_tags',
    titles: titles.join('|'),
  });
  for (const [name, value] of Object.entries(more)) parameters.set(name, value);
  return `https://${ENGLISH_HOST}/w/api.php?${parameters.toString()}`;
}

async function askEnglish(byQid: ReadonlyMap<string, string>, context: StepContext): Promise<void> {
  const titles = [...new Set(byQid.values())];
  for (const group of groupTitles(ENGLISH_HOST, titles)) {
    context.signal.throwIfAborted();
    const answer = emptyAnswer();
    await askQuery((more) => englishUrl(group, more), context, answer);
    const learnt = new Map<string, Omit<ItemRecord, 'version'>>();
    for (const [qid, title] of byQid) {
      if (!group.includes(title)) continue;
      const page = resolveTitle(answer, title);
      if (page === undefined) continue;
      learnt.set(qid, { english: title, topics: page.missing ? {} : { ...page.rawTopics } });
    }
    await remember(context.db, learnt);
  }
}

// ---- Stage 3: the per-page model ----

/** Statuses by which the model says it cannot read the page: it has no topics to give. */
const MODEL_CANNOT = new Set([400, 404]);

/**
 * The topics of the model's answer, `{prediction: {results: [{topic, score}]}}`. Throws
 * `UnreadableAnswer` for anything else.
 */
export function readModel(body: string): Record<string, number> {
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new UnreadableAnswer('The topic model did not answer in JSON');
  }
  const prediction = isRecord(reply) ? reply['prediction'] : undefined;
  const results = isRecord(prediction) ? prediction['results'] : undefined;
  if (!Array.isArray(results)) throw new UnreadableAnswer('The topic model answered without results');
  const topics: Record<string, number> = {};
  for (const result of results) {
    if (!isRecord(result)) continue;
    const { topic, score } = result;
    if (typeof topic !== 'string' || topic === '' || typeof score !== 'number' || !Number.isFinite(score) || score <= 0) continue;
    topics[topic] = Math.max(topics[topic] ?? 0, Math.min(score, 1));
  }
  return topics;
}

async function askModel(key: string, context: StepContext): Promise<Record<string, number>> {
  const page = wikiPage(key);
  if (page === undefined) return {};
  const result = await context.request({ url: MODEL_URL, json: { page_title: page.title.replaceAll(' ', '_'), lang: page.lang } });
  if (result.kind === 'error') {
    if (result.status !== undefined && MODEL_CANNOT.has(result.status)) return {};
    throw new Error(result.reason);
  }
  return readModel(result.text);
}

// ---- The step ----

function finished(job: Job, now: number): Job {
  const done: Job = { ...job, state: 'done', attempts: 0, notBefore: 0, version: TOPIC_FALLBACK_VERSION, doneAt: now };
  delete done.error;
  return done;
}

function moved(job: Job, host: string): Job {
  const next: Job = { ...job, host, attempts: 0, notBefore: 0 };
  delete next.error;
  return next;
}

/** Saves the model's topics for one page and finishes its job, if the page still needs them. */
async function saveModel(db: ArchiveDb, key: string, topics: Record<string, number>, items: ReadonlyMap<string, ItemRecord>, now: number): Promise<void> {
  await write(db, ['facts', 'jobs'], async (tx) => {
    const current = await tx.objectStore('facts').get(key);
    const plan = planOf(key, current, items);
    // Saved again meanwhile (`wiki-meta` found topics, or the page went missing): the next run
    // looks at it afresh.
    if (current === undefined || plan.kind !== 'ask' || plan.stage !== 'model') return;
    const job = await tx.objectStore('jobs').get([key, STEP]);
    if (job?.state !== 'waiting') return;
    if (Object.keys(topics).length > 0) await tx.objectStore('facts').put({ ...current, rawTopics: topics });
    await tx.objectStore('jobs').put(finished(job, now));
  });
}

async function run(jobs: readonly Job[], context: StepContext): Promise<ReadonlyMap<string, JobOutcome>> {
  const outcomes = new Map<string, JobOutcome>();
  const lane = jobs[0]?.host;
  if (lane === undefined) return outcomes;
  const mine = jobs.filter((job) => {
    if (wikiPage(job.key) !== undefined) return true;
    outcomes.set(job.key, { kind: 'failed', reason: 'Not a Wikipedia article' });
    return false;
  });
  const keys = mine.map((job) => job.key);
  const facts = await readFacts(context.db, keys);
  const items = await readItems(context.db, facts.values());
  const plans = new Map(keys.map((key) => [key, planOf(key, facts.get(key), items)]));
  const asking = (stage: Stage): string[] => keys.filter((key) => {
    const plan = plans.get(key);
    return plan?.kind === 'ask' && plan.stage === stage && plan.host === lane;
  });

  // This lane's own stage: the requests first, each answer saved as it comes.
  const asked = new Set<string>();
  if (lane === WIKIDATA_HOST) {
    const qids = new Set(asking('sitelinks').map((key) => facts.get(key)?.qid ?? ''));
    qids.delete('');
    await askSitelinks([...qids], context);
    for (const key of asking('sitelinks')) asked.add(key);
  } else if (lane === ENGLISH_HOST) {
    const byQid = new Map<string, string>();
    for (const key of asking('english')) {
      const qid = facts.get(key)?.qid;
      const english = qid === undefined ? undefined : items.get(qid)?.english;
      if (qid !== undefined && typeof english === 'string') byQid.set(qid, english);
      asked.add(key);
    }
    await askEnglish(byQid, context);
  } else if (lane === MODEL_HOST) {
    for (const key of asking('model').slice(0, MODEL_PER_RUN)) {
      context.signal.throwIfAborted();
      await saveModel(context.db, key, await askModel(key, context), items, context.now());
      outcomes.set(key, { kind: 'saved' });
    }
  }

  // Then every other job, in one transaction with the facts, so that a page `wiki-meta` saves
  // meanwhile is either seen here or queued again after.
  const learnt = await readItems(context.db, facts.values());
  const now = context.now();
  await write(context.db, ['facts', 'jobs'], async (tx) => {
    const factsStore = tx.objectStore('facts');
    const jobsStore = tx.objectStore('jobs');
    for (const key of keys) {
      if (outcomes.has(key)) continue;
      const stored = await jobsStore.get([key, STEP]);
      if (stored?.state !== 'waiting') {
        outcomes.set(key, { kind: 'saved' });
        continue;
      }
      const current = await factsStore.get(key);
      const plan = planOf(key, current, learnt);
      if (plan.kind === 'ask' && plan.host === lane) {
        // Asked and still unknown: the answer left it out. Not asked: its turn comes next run.
        outcomes.set(key, asked.has(key) ? { kind: 'retry', reason: `${lane} did not answer about the page` } : { kind: 'saved' });
        continue;
      }
      if (plan.kind === 'ask') {
        await jobsStore.put(moved(stored, plan.host));
      } else {
        if (plan.kind === 'adopt' && current !== undefined) await factsStore.put({ ...current, rawTopics: withAdopted(current.rawTopics, plan.topics) });
        await jobsStore.put(finished(stored, now));
      }
      outcomes.set(key, { kind: 'saved' });
    }
  });
  return outcomes;
}

/** Wikipedia's articles, starting on their own edition's lane, after `wiki-meta`. */
function host(page: Page): string | undefined {
  if (page.site !== 'wikipedia' || page.kind !== 'article' || page.lang === undefined) return undefined;
  return `${page.lang}.wikipedia.org`;
}

export const topicFallback: Step = { step: STEP, version: TOPIC_FALLBACK_VERSION, batch: WIKI_BATCH, host, run };
