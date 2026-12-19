// The enrichment queue (BRIEF.md section 8, PLAN.md task 3.1). Jobs live in the `jobs` store, one
// per page and step, so a worker the browser stops loses nothing (PLAN.md section 2, invariant
// 3). Each host is a lane: one request at a time, spaced from the end of the previous one, as
// long as the host's own `Retry-After` or the backoff after a 429 asks. That state is in `meta`
// too, so a new worker keeps the spacing of the one before. Work goes in slices that end before
// the browser's limits on a service worker, and `chrome.alarms` wakes the next one.

import { parseSettings, SETTINGS_META } from '../core/settings';
import type { Job, JobStep, Page } from '../core/types';
import { onArchiveChange } from '../db/changes';
import { DB_NAME, openArchive, read, write, type ArchiveDb } from '../db/index';
import { isWakeMessage } from '../db/jobs';
import { loadSettings } from '../db/settings';
import { allowedUrl, isAllowedHost, NotAllowedError, send as sendRequest, spacingOf, type EnrichRequest, type HttpResult } from '../enrich/http';
import { STEPS, type JobOutcome, type Step, type StepContext } from '../enrich/steps';
import type { TabPage } from '../enrich/tab-page';
import { readTab as readOpenTab } from '../enrich/tabs';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;

/** A job is tried at most this many times before it is failed for good. */
export const MAX_ATTEMPTS = 6;
/** The first wait after a failure; each next one doubles. */
export const FIRST_BACKOFF = 30 * SECOND;
/** The longest any wait may be, a host's `Retry-After` included. */
export const MAX_WAIT = DAY;
/**
 * How long a slice starts requests. The browser stops a worker 30 s after its last event or
 * extension call; a slice starts with one and ends, its last request included, before that.
 */
export const SLICE = 20 * SECOND;

/** The wait before try `n + 1` after `n` failures, or after a host's `n`-th 429 in a row. */
export function backoff(n: number): number {
  return Math.min(FIRST_BACKOFF * 2 ** Math.max(0, n - 1), MAX_WAIT);
}

// ---- Time ----

export interface Clock {
  now(): number;
  /** Resolves after `ms`; rejects with the signal's reason as soon as it is aborted. */
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}

export const realClock: Clock = {
  now: () => Date.now(),
  sleep: (ms, signal) =>
    new Promise<void>((resolve, reject) => {
      if (signal.aborted) {
        reject(signal.reason as Error);
        return;
      }
      const onAbort = (): void => {
        clearTimeout(timer);
        reject(signal.reason as Error);
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, Math.max(0, ms));
      signal.addEventListener('abort', onAbort, { once: true });
    }),
};

// ---- Hosts ----

/** The `meta` record of one host's lane. */
export function hostMeta(host: string): string {
  return `enrich-host:${host}`;
}

export interface HostState {
  /** When the last request to the host started or, once it ended, ended. */
  lastRequest: number;
  /** Not asked before this time: its `Retry-After`, or the backoff after a 429. */
  pausedUntil: number;
  /** 429s in a row, for the backoff. */
  strikes: number;
}

function number(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

export function parseHost(value: unknown): HostState {
  const record = typeof value === 'object' && value !== null ? (value as Partial<Record<keyof HostState, unknown>>) : {};
  return { lastRequest: number(record.lastRequest), pausedUntil: number(record.pausedUntil), strikes: number(record.strikes) };
}

/** A clock set back, or a damaged record, never stalls a lane for longer than one wait. */
function clamp(state: HostState, now: number): HostState {
  return {
    ...state,
    lastRequest: Math.min(state.lastRequest, now),
    pausedUntil: Math.min(state.pausedUntil, now + MAX_WAIT),
  };
}

function readyAt(state: HostState, spacing: number): number {
  return Math.max(state.lastRequest + spacing, state.pausedUntil);
}

async function hostReadyAt(db: ArchiveDb, host: string, now: number): Promise<number> {
  const record = await read(db, ['meta'], (tx) => tx.objectStore('meta').get(hostMeta(host)));
  return readyAt(clamp(parseHost(record?.value), now), spacingOf(host));
}

/**
 * Takes the host for one request if its spacing has passed and lookups are on, saving the start
 * before anything is sent. Otherwise says how long to wait.
 */
function claimHost(db: ArchiveDb, host: string, now: number): Promise<{ off: boolean; wait: number }> {
  return write(db, ['meta'], async (tx) => {
    const store = tx.objectStore('meta');
    const [settings, record] = await Promise.all([store.get(SETTINGS_META), store.get(hostMeta(host))]);
    if (!parseSettings(settings?.value).lookups) return { off: true, wait: 0 };
    const stored = parseHost(record?.value);
    const state = clamp(stored, now);
    const ready = readyAt(state, spacingOf(host));
    if (ready > now) {
      if (state.lastRequest !== stored.lastRequest || state.pausedUntil !== stored.pausedUntil) {
        await store.put({ name: hostMeta(host), value: state });
      }
      return { off: false, wait: ready - now };
    }
    await store.put({ name: hostMeta(host), value: { ...state, lastRequest: now } });
    return { off: false, wait: 0 };
  });
}

/** Saves the end of a request, and how long the host asked to be left alone. */
function finishHost(db: ArchiveDb, host: string, end: number, result: HttpResult): Promise<void> {
  return write(db, ['meta'], async (tx) => {
    const store = tx.objectStore('meta');
    const state = parseHost((await store.get(hostMeta(host)))?.value);
    let { pausedUntil, strikes } = state;
    if (result.kind === 'throttled') {
      strikes += 1;
      // Its own word when it gives one; otherwise longer each time it says no.
      pausedUntil = end + Math.min(result.retryAfter ?? backoff(strikes), MAX_WAIT);
    } else if (result.kind === 'ok') {
      strikes = 0;
    }
    await store.put({ name: hostMeta(host), value: { lastRequest: end, pausedUntil, strikes } });
  });
}

/** The host asked to slow down; its jobs go back as they were. */
class Throttled extends Error {
  override readonly name = 'Throttled';
}

/** The owner turned lookups off. */
export class LookupsOff extends Error {
  override readonly name = 'LookupsOff';
  constructor() {
    super('Online lookups were turned off');
  }
}

// ---- Planning: which jobs exist ----

/** The `meta` record that says what the last plan saw, so an unchanged archive is not planned again. */
export const PLAN_META = 'enrich-plan';

interface PlanMark {
  pages: number;
  newest: number;
  steps: string;
}

/** How many jobs one transaction of the plan writes. */
const PLAN_CHUNK = 500;

function jobId(key: string, step: JobStep): string {
  return `${key}\n${step}`;
}

const STATES = new Set<unknown>(['waiting', 'done', 'failed']);

function isWellFormed(job: Job): boolean {
  return (
    STATES.has(job.state) &&
    typeof job.host === 'string' &&
    typeof job.lastVisit === 'number' &&
    typeof job.version === 'number' &&
    typeof job.attempts === 'number' &&
    typeof job.notBefore === 'number'
  );
}

/** The job a page needs for a step, given the one stored; undefined when the stored one is right. */
export function reconcile(current: Job | undefined, page: Page, step: Step, host: string): Job | undefined {
  if (current === undefined || !isWellFormed(current)) {
    return { key: page.key, step: step.step, state: 'waiting', attempts: 0, notBefore: 0, host, lastVisit: page.lastVisit, version: 0 };
  }
  if (current.state === 'waiting') {
    // Visited again: it moves up the queue.
    return current.host === host && current.lastVisit === page.lastVisit ? undefined : { ...current, host, lastVisit: page.lastVisit };
  }
  if (current.version < step.version) {
    const again: Job = { ...current, state: 'waiting', attempts: 0, notBefore: 0, host, lastVisit: page.lastVisit };
    delete again.error;
    return again;
  }
  return undefined;
}

async function planMark(db: ArchiveDb, steps: readonly Step[]): Promise<{ seen: PlanMark; stored: unknown }> {
  return read(db, ['pages', 'meta'], async (tx) => {
    const [pages, newest, stored] = await Promise.all([
      tx.objectStore('pages').count(),
      tx.objectStore('pages').index('lastVisit').openKeyCursor(null, 'prev'),
      tx.objectStore('meta').get(PLAN_META),
    ]);
    return { seen: { pages, newest: newest?.key ?? 0, steps: steps.map((s) => `${s.step}@${String(s.version)}`).join(',') }, stored: stored?.value };
  });
}

function sameMark(a: PlanMark, b: unknown): boolean {
  if (typeof b !== 'object' || b === null) return false;
  const other = b as Partial<PlanMark>;
  return a.pages === other.pages && a.newest === other.newest && a.steps === other.steps;
}

/**
 * Gives every page the jobs its steps need, newest visit first in each lane, queues again what an
 * older version of a step finished, and drops the jobs of pages that are gone. Skipped when the
 * pages and the steps are as the last plan saw them.
 */
export async function plan(db: ArchiveDb, steps: readonly Step[]): Promise<void> {
  const { seen, stored } = await planMark(db, steps);
  if (sameMark(seen, stored)) return;
  const byName = new Map(steps.map((step) => [step.step, step]));
  const [pages, jobs] = await read(db, ['pages', 'jobs'], (tx) => Promise.all([tx.objectStore('pages').getAll(), tx.objectStore('jobs').getAll()]));

  const existing = new Map(jobs.map((job) => [jobId(job.key, job.step), job]));
  const wanted = new Set<string>();
  const changes: { page: Page; step: Step; host: string }[] = [];
  for (const page of pages) {
    for (const step of steps) {
      const host = step.host(page);
      if (host === undefined || !isAllowedHost(host)) continue;
      const id = jobId(page.key, step.step);
      wanted.add(id);
      if (reconcile(existing.get(id), page, step, host) !== undefined) changes.push({ page, step, host });
    }
  }
  // A step this version does not know keeps its jobs, for the version that does.
  const gone = jobs.filter((job) => byName.has(job.step) && !wanted.has(jobId(job.key, job.step)));

  for (let i = 0; i < changes.length; i += PLAN_CHUNK) {
    const chunk = changes.slice(i, i + PLAN_CHUNK);
    await write(db, ['jobs'], async (tx) => {
      const store = tx.objectStore('jobs');
      for (const { page, step, host } of chunk) {
        // Again against the stored job: a lane may have finished it since it was read.
        const job = reconcile(await store.get([page.key, step.step]), page, step, host);
        if (job !== undefined) await store.put(job);
      }
    });
  }
  for (let i = 0; i < gone.length; i += PLAN_CHUNK) {
    const chunk = gone.slice(i, i + PLAN_CHUNK);
    await write(db, ['jobs'], async (tx) => {
      for (const job of chunk) await tx.objectStore('jobs').delete([job.key, job.step]);
    });
  }
  await write(db, ['meta'], (tx) => tx.objectStore('meta').put({ name: PLAN_META, value: seen }));
}

// ---- Lanes ----

/** The hosts with jobs waiting. */
async function waitingHosts(db: ArchiveDb): Promise<string[]> {
  return read(db, ['jobs'], async (tx) => {
    const hosts: string[] = [];
    const index = tx.objectStore('jobs').index('state-host-lastVisit');
    let cursor = await index.openKeyCursor(IDBKeyRange.bound(['waiting'], ['waiting', []]));
    while (cursor) {
      const host = cursor.key[1];
      hosts.push(host);
      // Past every job of this host: an array sorts after every number.
      cursor = await cursor.continue(['waiting', host, []] as unknown as [Job['state'], string, number]);
    }
    return hosts;
  });
}

interface Picked {
  step?: Step;
  /** Due now, newest visit first, all of one step. */
  jobs: Job[];
  /** When none is due: when the first one is. */
  next?: number;
}

async function pick(db: ArchiveDb, host: string, byName: ReadonlyMap<JobStep, Step>, now: number): Promise<Picked> {
  return read(db, ['jobs'], async (tx) => {
    const range = IDBKeyRange.bound(['waiting', host, -Infinity], ['waiting', host, Infinity]);
    let cursor = await tx.objectStore('jobs').index('state-host-lastVisit').openCursor(range, 'prev');
    const picked: Picked = { jobs: [] };
    while (cursor) {
      const job = cursor.value;
      const step = byName.get(job.step);
      if (step !== undefined) {
        if (job.notBefore > now) {
          picked.next = Math.min(picked.next ?? Infinity, job.notBefore);
        } else if (picked.step === undefined || picked.step === step) {
          picked.step = step;
          picked.jobs.push(job);
          if (picked.jobs.length >= Math.max(1, step.batch ?? 1)) break;
        }
      }
      cursor = await cursor.continue();
    }
    return picked;
  });
}

/** The job after one run of its step. */
export function afterRun(job: Job, step: Step, outcome: JobOutcome, now: number): Job {
  if (outcome.kind === 'done' || outcome.kind === 'saved') {
    const done: Job = { ...job, state: 'done', attempts: 0, notBefore: 0, version: step.version, doneAt: now };
    delete done.error;
    return done;
  }
  const attempts = outcome.kind === 'retry' ? job.attempts + 1 : job.attempts;
  if (outcome.kind === 'failed' || attempts >= MAX_ATTEMPTS) {
    return { ...job, state: 'failed', attempts, version: step.version, doneAt: now, error: outcome.reason };
  }
  return { ...job, attempts, notBefore: now + backoff(attempts), error: outcome.reason };
}

function settle(db: ArchiveDb, step: Step, jobs: readonly Job[], outcomes: ReadonlyMap<string, JobOutcome>, now: number): Promise<void> {
  return write(db, ['jobs'], async (tx) => {
    const store = tx.objectStore('jobs');
    for (const job of jobs) {
      const current = await store.get([job.key, job.step]);
      // Retried, planned again or dropped while it ran: this run no longer answers for it.
      if (current?.state !== 'waiting') continue;
      const outcome = outcomes.get(job.key) ?? { kind: 'retry', reason: 'The lookup gave no result' };
      if (outcome.kind === 'saved') continue;
      await store.put(afterRun(current, step, outcome, now));
    }
  });
}

// ---- Slices ----

export type Send = (request: EnrichRequest, signal: AbortSignal) => Promise<HttpResult>;

const sendThroughHttp: Send = (request, signal) => sendRequest(request, { signal });

export interface SliceOptions {
  steps?: readonly Step[];
  clock?: Clock;
  /** Tests answer in place of `src/enrich/http.ts`. */
  send?: Send;
  /** How long the slice starts requests. */
  length?: number;
  /** Aborted: the slice stops at once and leaves its jobs as they are. */
  signal?: AbortSignal;
  /** Reads a page from a tab where it is open (`src/enrich/tabs.ts`); none in unit tests. */
  readTab?: (key: string) => Promise<TabPage | undefined>;
}

export interface SliceResult {
  /** When there is work next; undefined when nothing waits. */
  next: number | undefined;
  /** Lookups are off: nothing was sent, or what was in flight was stopped. */
  off: boolean;
}

/**
 * Runs the queue for one slice: plans, then runs every lane until the slice ends or nothing is
 * due before it does. Turning lookups off stops it at once, a request in flight included.
 */
export async function runSlice(db: ArchiveDb, options: SliceOptions = {}): Promise<SliceResult> {
  const { steps = STEPS, clock = realClock, send = sendThroughHttp, length = SLICE, signal: outer, readTab } = options;
  if (!(await loadSettings(db)).lookups) return { next: undefined, off: true };
  if (steps.length === 0) return { next: undefined, off: false };

  const controller = new AbortController();
  const { signal } = controller;
  const stopFromOutside = (): void => {
    controller.abort(outer?.reason);
  };
  if (outer?.aborted === true) stopFromOutside();
  outer?.addEventListener('abort', stopFromOutside, { once: true });
  // A dashboard turning lookups off says so on the archive's channel; the check before each
  // request catches it too if the message is missed.
  const stopWatching = onArchiveChange((change) => {
    if (change.db !== db.name || !change.stores.includes('meta') || signal.aborted) return;
    loadSettings(db).then(
      (settings) => {
        if (!settings.lookups) controller.abort(new LookupsOff());
      },
      () => undefined,
    );
  });

  const byName = new Map(steps.map((step) => [step.step, step]));

  const request = async (host: string, wanted: EnrichRequest): Promise<Exclude<HttpResult, { kind: 'throttled' }>> => {
    // A lane asks its own host only, so that the spacing it keeps is the host's.
    if (allowedUrl(wanted.url).hostname !== host) throw new NotAllowedError(wanted.url);
    for (;;) {
      signal.throwIfAborted();
      const claim = await claimHost(db, host, clock.now());
      if (claim.off) controller.abort(new LookupsOff());
      signal.throwIfAborted();
      if (claim.wait === 0) break;
      await clock.sleep(claim.wait, signal);
    }
    const result = await send(wanted, signal);
    await finishHost(db, host, clock.now(), result);
    if (result.kind === 'throttled') throw new Throttled(`${host} asked to slow down`);
    return result;
  };

  const runJobs = async (host: string, step: Step, jobs: Job[]): Promise<void> => {
    const context: StepContext = { db, signal, now: () => clock.now(), request: (wanted) => request(host, wanted) };
    if (readTab !== undefined) context.readTab = readTab;
    let outcomes: ReadonlyMap<string, JobOutcome>;
    try {
      outcomes = await step.run(jobs, context);
    } catch (error) {
      if (signal.aborted || error instanceof Throttled) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      const outcome: JobOutcome = error instanceof NotAllowedError ? { kind: 'failed', reason } : { kind: 'retry', reason };
      outcomes = new Map(jobs.map((job) => [job.key, outcome]));
    }
    await settle(db, step, jobs, outcomes, clock.now());
  };

  const lane = async (host: string, deadline: number): Promise<number | undefined> => {
    for (;;) {
      signal.throwIfAborted();
      const now = clock.now();
      const picked = await pick(db, host, byName, now);
      if (picked.step === undefined) {
        if (picked.next === undefined) return undefined;
        const at = Math.max(picked.next, now);
        if (at >= deadline) return at;
        await clock.sleep(at - now, signal);
        continue;
      }
      const start = Math.max(await hostReadyAt(db, host, now), now);
      if (start >= deadline) return start;
      if (start > now) {
        await clock.sleep(start - now, signal);
        continue;
      }
      try {
        await runJobs(host, picked.step, picked.jobs);
      } catch (error) {
        // The host's pause is saved; the loop waits for it.
        if (!(error instanceof Throttled)) throw error;
      }
    }
  };

  try {
    await plan(db, steps);
    const deadline = clock.now() + length;
    const hosts = (await waitingHosts(db)).filter(isAllowedHost);
    let broken: { error: unknown } | undefined;
    const nexts = await Promise.all(
      hosts.map((host) =>
        lane(host, deadline).catch((error: unknown) => {
          // A lane stopped by the signal just ends. One broken stops the others; the next
          // slice starts them again.
          if (!signal.aborted) {
            broken = { error };
            controller.abort(error);
          }
          return undefined;
        }),
      ),
    );
    if (broken !== undefined) throw broken.error;
    if (signal.reason instanceof LookupsOff) return { next: undefined, off: true };
    const times = nexts.filter((next): next is number => next !== undefined);
    if (!signal.aborted) {
      // A step may queue a job for another host's lane after that lane found nothing and ended
      // (`treccani` queues `concept` again); the next slice runs it.
      const ended = new Set(hosts.filter((_, i) => nexts[i] === undefined));
      for (const host of (await waitingHosts(db)).filter(isAllowedHost)) {
        if (hosts.includes(host) && !ended.has(host)) continue;
        const now = clock.now();
        const picked = await pick(db, host, byName, now);
        const due = picked.step === undefined ? picked.next : now;
        if (due !== undefined) times.push(Math.max(due, await hostReadyAt(db, host, now)));
      }
    }
    return { next: times.length > 0 ? Math.min(...times) : undefined, off: false };
  } finally {
    stopWatching();
    outer?.removeEventListener('abort', stopFromOutside);
  }
}

// ---- The service worker ----

/** The alarm that wakes the queue: the next slice, a stopped worker's watchdog, or the sweep. */
export const QUEUE_ALARM = 'enrich';
/** A slice that has not ended by then was in a worker the browser stopped. */
const WATCHDOG = SLICE + 5 * SECOND;
/** With nothing waiting, how often the queue looks for pages imported while the worker slept. */
const SWEEP_MINUTES = 30;
/** Changes in a burst, as an import makes, wake the queue once, this long after the last. */
const QUIET = 2 * SECOND;

let running: Promise<void> | undefined;
/** How many times a run was asked for. */
let asked = 0;
let quiet: ReturnType<typeof setTimeout> | undefined;

/**
 * Runs slices while there is work due within one, then sets the alarm for the next. Asked again
 * while it runs, it plans again after, so that pages recorded meanwhile are seen.
 */
export function runQueue(steps: readonly Step[] = STEPS): Promise<void> {
  asked++;
  if (running !== undefined) return running;
  if (steps.length === 0) return Promise.resolve();
  const current = (async () => {
    let db: ArchiveDb | undefined;
    try {
      db = await openArchive();
      let seen: number;
      let again: boolean;
      do {
        seen = asked;
        again = false;
        // If the browser stops this worker in the middle, the alarm starts the next one.
        await chrome.alarms.create(QUEUE_ALARM, { when: Date.now() + WATCHDOG });
        const result = await runSlice(db, { steps, readTab: readOpenTab });
        if (result.off) {
          // Turning lookups on again wakes the queue (src/ui/enrich-status.tsx).
          await chrome.alarms.clear(QUEUE_ALARM);
        } else if (result.next === undefined) {
          await chrome.alarms.create(QUEUE_ALARM, { delayInMinutes: SWEEP_MINUTES, periodInMinutes: SWEEP_MINUTES });
        } else if (result.next - Date.now() < SLICE) {
          again = true;
        } else {
          await chrome.alarms.create(QUEUE_ALARM, { when: result.next });
        }
      } while (again || asked !== seen);
    } catch (error) {
      // The watchdog alarm tries again.
      console.error('WikiTrace: the enrichment queue failed', error);
    } finally {
      db?.close();
    }
  })().finally(() => {
    running = undefined;
  });
  running = current;
  return current;
}

/** Adds the queue's listeners; called synchronously on every start of the service worker. */
export function startQueue(steps: readonly Step[] = STEPS): void {
  const soon = (): void => {
    clearTimeout(quiet);
    quiet = setTimeout(() => {
      quiet = undefined;
      void runQueue(steps);
    }, QUIET);
  };
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === QUEUE_ALARM) void runQueue(steps);
  });
  chrome.runtime.onStartup.addListener(() => {
    void runQueue(steps);
  });
  // From the dashboard: a Retry, the switch turned on, an import.
  chrome.runtime.onMessage.addListener((message) => {
    if (isWakeMessage(message)) soon();
  });
  // Pages recorded by live tracking here, or by a dashboard while this worker is awake.
  onArchiveChange((change) => {
    if (change.db === DB_NAME && change.stores.includes('pages')) soon();
  });
  // Every start of the worker goes on with what the last one left.
  void runQueue(steps);
}
