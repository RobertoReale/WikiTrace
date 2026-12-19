// The enrichment queue (src/background/queue.ts) on fake-indexeddb, with a fake clock and a fake
// server in place of src/enrich/http.ts. The clock moves to the next timer only once the archive
// has gone quiet, so each request's time is virtual and exact enough to check spacing to the
// millisecond.

import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { backoff, FIRST_BACKOFF, hostMeta, MAX_ATTEMPTS, MAX_WAIT, runSlice, type Clock, type Send, type SliceResult } from '../../src/background/queue';
import { identifyPage } from '../../src/core/keys';
import type { Job, JobStep, Page } from '../../src/core/types';
import { openArchive, read, write, type ArchiveDb } from '../../src/db/index';
import { queueStatus, retryFailed } from '../../src/db/jobs';
import { recordVisits, removePage } from '../../src/db/record';
import { saveSettings } from '../../src/db/settings';
import type { HttpResult } from '../../src/enrich/http';
import type { JobOutcome, Step } from '../../src/enrich/steps';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 11, 1, 9, 0, 0);

let counter = 0;
const open: ArchiveDb[] = [];

async function fresh(): Promise<ArchiveDb> {
  const db = await openArchive({ name: `queue-${String(++counter)}` });
  open.push(db);
  return db;
}

afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

// ---- A clock that moves only when told ----

interface Timer {
  at: number;
  resolve: () => void;
}

/** Lets every pending task of fake-indexeddb, which runs on setImmediate, go as far as it can. */
async function quiet(): Promise<void> {
  for (let i = 0; i < 200; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

class FakeClock implements Clock {
  private timers: Timer[] = [];
  constructor(public time: number) {}

  now(): number {
    return this.time;
  }

  sleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (signal.aborted) {
        reject(signal.reason as Error);
        return;
      }
      const timer: Timer = { at: this.time + Math.max(0, ms), resolve };
      this.timers.push(timer);
      signal.addEventListener(
        'abort',
        () => {
          this.timers = this.timers.filter((t) => t !== timer);
          reject(signal.reason as Error);
        },
        { once: true },
      );
    });
  }

  /** Runs `work` to its end, moving time to the next timer whenever all else is waiting. */
  async run<T>(work: Promise<T>): Promise<T> {
    const progress = { settled: false };
    const result = work.finally(() => {
      progress.settled = true;
    });
    result.catch(() => undefined);
    const giveUp = Date.now() + 20_000;
    for (;;) {
      await quiet();
      if (progress.settled) break;
      if (Date.now() > giveUp) throw new Error('the queue is stuck');
      if (this.timers.length === 0) continue;
      const at = Math.min(...this.timers.map((t) => t.at));
      this.time = Math.max(this.time, at);
      const due = this.timers.filter((t) => t.at <= this.time);
      this.timers = this.timers.filter((t) => t.at > this.time);
      for (const timer of due) timer.resolve();
    }
    return result;
  }
}

// ---- A server that answers in virtual time ----

interface Call {
  host: string;
  /** The job keys the request is about. */
  keys: string[];
  start: number;
  end?: number;
  aborted?: boolean;
}

class FakeServer {
  readonly calls: Call[] = [];
  /** The answer to the `n`-th request (from 1) to its host. */
  answer: (call: Call, n: number) => HttpResult = () => ({ kind: 'ok', status: 200, text: '{}' });
  /** Called as each request arrives. */
  onCall: (call: Call) => void = () => undefined;
  /** How long an answer takes; undefined: it never comes, unless the request is cancelled. */
  latency: number | undefined = 200;

  constructor(private readonly clock: FakeClock) {}

  readonly send: Send = async (request, signal) => {
    const url = new URL(request.url);
    const call: Call = { host: url.hostname, keys: (url.searchParams.get('titles') ?? '').split('|'), start: this.clock.now() };
    this.calls.push(call);
    const n = this.calls.filter((c) => c.host === call.host).length;
    this.onCall(call);
    try {
      if (this.latency === undefined) {
        await new Promise<never>((_resolve, reject) => {
          signal.addEventListener('abort', () => { reject(signal.reason as Error); }, { once: true });
        });
      }
      await this.clock.sleep(this.latency ?? 0, signal);
    } catch (error) {
      call.aborted = true;
      throw error;
    }
    call.end = this.clock.now();
    return this.answer(call, n);
  };

  of(host: string): Call[] {
    return this.calls.filter((call) => call.host === host);
  }

  /** How many requests asked about each key. */
  asked(): Map<string, number> {
    const counts = new Map<string, number>();
    for (const call of this.calls) for (const key of call.keys) counts.set(key, (counts.get(key) ?? 0) + 1);
    return counts;
  }
}

// ---- Steps that ask the fake server ----

const wikiHost = (page: Page): string | undefined => (page.site === 'wikipedia' && page.lang !== undefined ? `${page.lang}.wikipedia.org` : undefined);
const treccaniHost = (page: Page): string | undefined => (page.site === 'treccani' ? 'www.treccani.it' : undefined);

interface LookupOptions {
  version?: number;
  batch?: number;
  /** The outcome of each job; by default done on a 2xx, tried again otherwise. */
  outcome?: (key: string, result: Exclude<HttpResult, { kind: 'throttled' }>) => JobOutcome;
}

function lookup(step: JobStep, host: (page: Page) => string | undefined, options: LookupOptions = {}): Step {
  const definition: Step = {
    step,
    version: options.version ?? 1,
    host,
    async run(jobs, context) {
      const first = jobs[0];
      if (first === undefined) throw new Error('a run without jobs');
      const titles = jobs.map((job) => job.key).join('|');
      const result = await context.request({ url: `https://${first.host}/w/api.php?titles=${encodeURIComponent(titles)}` });
      const outcome = (key: string): JobOutcome =>
        options.outcome?.(key, result) ?? (result.kind === 'ok' ? { kind: 'done' } : { kind: 'retry', reason: result.reason });
      return new Map(jobs.map((job) => [job.key, outcome(job.key)]));
    },
  };
  if (options.batch !== undefined) definition.batch = options.batch;
  return definition;
}

const WIKI_META = lookup('wiki-meta', wikiHost);
const TRECCANI = lookup('treccani', treccaniHost);

function keyOf(url: string): string {
  const identity = identifyPage(url);
  if (identity === null) throw new Error(`${url} is no tracked page`);
  return identity.key;
}

const it_ = (i: number): string => `https://it.wikipedia.org/wiki/Prova_${String(i)}`;
const en = (i: number): string => `https://en.wikipedia.org/wiki/Test_${String(i)}`;
const treccani = (i: number): string => `https://www.treccani.it/enciclopedia/voce-${String(i)}/`;

/** Visits each address once, a minute apart in the given order: the last one is the newest. */
async function visit(db: ArchiveDb, urls: readonly string[], start = T0 - DAY): Promise<void> {
  await recordVisits(
    db,
    urls.map((url, i) => ({ url, time: start + i * MINUTE, how: 'link', source: 'live' })),
  );
}

function jobs(db: ArchiveDb): Promise<Job[]> {
  return read(db, ['jobs'], (tx) => tx.objectStore('jobs').getAll());
}

/** Runs slices as the service worker does, the alarm moving the clock to the next one. */
async function drain(db: ArchiveDb, clock: FakeClock, server: FakeServer, steps: readonly Step[], length?: number): Promise<SliceResult> {
  for (let slice = 0; slice < 200; slice++) {
    const result = await clock.run(runSlice(db, { steps, clock, send: server.send, ...(length === undefined ? {} : { length }) }));
    if (result.off || result.next === undefined) return result;
    clock.time = Math.max(clock.time, result.next);
  }
  throw new Error('the queue did not drain');
}

/** Checks one request at a time to `host`, each one at least `spacing` after the end of the one before. */
function expectSpaced(calls: readonly Call[], spacing: number): void {
  for (let i = 1; i < calls.length; i++) {
    const before = calls[i - 1];
    const call = calls[i];
    if (before === undefined || call === undefined) continue;
    expect(before.end, `request ${String(i)} ended`).toBeDefined();
    expect(call.start - (before.end ?? Infinity), `gap before request ${String(i + 1)} to ${call.host}`).toBeGreaterThanOrEqual(spacing);
  }
}

describe('backoff', () => {
  it('doubles from 30 s and never passes a day', () => {
    expect([1, 2, 3, 4, 5].map(backoff)).toEqual([30, 60, 120, 240, 480].map((s) => s * SECOND));
    expect(FIRST_BACKOFF).toBe(30 * SECOND);
    expect(backoff(12)).toBe(30 * SECOND * 2 ** 11);
    expect(backoff(13)).toBe(MAX_WAIT);
    expect(backoff(100)).toBe(DAY);
    expect(MAX_ATTEMPTS).toBe(6);
  });
});

describe('spacing', () => {
  it('asks each host one request at a time, its spacing after the previous one ended, and the hosts side by side', async () => {
    const db = await fresh();
    await visit(db, [...[1, 2, 3, 4, 5, 6].map(it_), ...[1, 2, 3, 4, 5, 6].map(en), ...[1, 2, 3].map(treccani)]);
    const clock = new FakeClock(T0);
    const server = new FakeServer(clock);
    expect(await drain(db, clock, server, [WIKI_META, TRECCANI])).toEqual({ next: undefined, off: false });

    expect(server.of('it.wikipedia.org')).toHaveLength(6);
    expect(server.of('en.wikipedia.org')).toHaveLength(6);
    expect(server.of('www.treccani.it')).toHaveLength(3);
    expectSpaced(server.of('it.wikipedia.org'), 1000);
    expectSpaced(server.of('en.wikipedia.org'), 1000);
    expectSpaced(server.of('www.treccani.it'), 3000);
    // Hosts do not wait for one another: requests to two hosts were in flight together.
    const [itFirst] = server.of('it.wikipedia.org');
    const [enFirst] = server.of('en.wikipedia.org');
    expect(enFirst?.start).toBeLessThan(itFirst?.end ?? 0);

    expect(new Set([...server.asked().values()])).toEqual(new Set([1]));
    expect((await jobs(db)).every((job) => job.state === 'done' && job.version === 1 && job.doneAt !== undefined)).toBe(true);
  });

  it('serves several pages with one request when the step takes a batch, all of one host', async () => {
    const db = await fresh();
    await visit(db, [...[1, 2, 3, 4, 5].map(it_), en(1)]);
    const clock = new FakeClock(T0);
    const server = new FakeServer(clock);
    await drain(db, clock, server, [lookup('wiki-meta', wikiHost, { batch: 2 })]);
    expect(server.of('it.wikipedia.org').map((call) => call.keys.length)).toEqual([2, 2, 1]);
    expect(server.of('en.wikipedia.org').map((call) => call.keys)).toEqual([[keyOf(en(1))]]);
    expectSpaced(server.of('it.wikipedia.org'), 1000);
  });

  it('looks up the newest visits first, and a page visited again moves up', async () => {
    const db = await fresh();
    await visit(db, [1, 2, 3, 4].map(it_));
    // Read again today: newer than every other.
    await visit(db, [it_(2)], T0 - HOUR);
    const clock = new FakeClock(T0);
    const server = new FakeServer(clock);
    await drain(db, clock, server, [WIKI_META]);
    expect(server.calls.map((call) => call.keys[0])).toEqual([2, 4, 3, 1].map((i) => keyOf(it_(i))));
  });
});

describe('a host that answers 429', () => {
  it('is left alone as long as its Retry-After says, which costs no attempt, while other hosts go on', async () => {
    const db = await fresh();
    await visit(db, [...[1, 2, 3, 4].map(it_), ...[1, 2, 3, 4, 5, 6].map(en)]);
    const clock = new FakeClock(T0);
    const server = new FakeServer(clock);
    server.answer = (call, n) => (call.host === 'it.wikipedia.org' && n === 2 ? { kind: 'throttled', status: 429, retryAfter: 120 * SECOND } : { kind: 'ok', status: 200, text: '{}' });
    await drain(db, clock, server, [WIKI_META]);

    const calls = server.of('it.wikipedia.org');
    const throttled = calls[1];
    expect(calls).toHaveLength(5);
    expect((calls[2]?.start ?? 0) - (throttled?.end ?? Infinity)).toBeGreaterThanOrEqual(120 * SECOND);
    // The throttled page was asked again, and every job is done without a failed try.
    expect(calls[2]?.keys).toEqual(throttled?.keys);
    expect((await jobs(db)).every((job) => job.state === 'done' && job.attempts === 0)).toBe(true);
    // English Wikipedia did not wait for Italian.
    const during = server.of('en.wikipedia.org').filter((call) => call.start > (throttled?.end ?? Infinity) && call.start < (calls[2]?.start ?? 0));
    expect(during.length).toBeGreaterThan(0);
  });

  it('without Retry-After, waits 30 s, then twice as long each time it says no again, and from 30 s after a success', async () => {
    const db = await fresh();
    await visit(db, [1, 2, 3, 4, 5].map(it_));
    const clock = new FakeClock(T0);
    const server = new FakeServer(clock);
    // Requests 2 and 3 are refused, 4 succeeds, 5 is refused, 6 and 7 succeed.
    server.answer = (_call, n) => ([2, 3, 5].includes(n) ? { kind: 'throttled', status: 429 } : { kind: 'ok', status: 200, text: '{}' });
    await drain(db, clock, server, [WIKI_META]);

    const calls = server.of('it.wikipedia.org');
    expect(calls).toHaveLength(8);
    const gap = (i: number): number => (calls[i]?.start ?? 0) - (calls[i - 1]?.end ?? Infinity);
    expect(gap(1)).toBeLessThan(30 * SECOND);
    expect(gap(2)).toBeGreaterThanOrEqual(30 * SECOND);
    expect(gap(2)).toBeLessThan(60 * SECOND);
    expect(gap(3)).toBeGreaterThanOrEqual(60 * SECOND);
    expect(gap(4)).toBeLessThan(30 * SECOND);
    expect(gap(5)).toBeGreaterThanOrEqual(30 * SECOND);
    expect(gap(5)).toBeLessThan(60 * SECOND);
    expect((await jobs(db)).every((job) => job.state === 'done' && job.attempts === 0)).toBe(true);
  });

  it('keeps its pause through a new worker: a long Retry-After is obeyed after a restart', async () => {
    const db = await fresh();
    await visit(db, [1, 2].map(it_));
    const clock = new FakeClock(T0);
    const server = new FakeServer(clock);
    server.answer = (_call, n) => (n === 1 ? { kind: 'throttled', status: 429, retryAfter: HOUR } : { kind: 'ok', status: 200, text: '{}' });
    const first = await clock.run(runSlice(db, { steps: [WIKI_META], clock, send: server.send }));
    const refused = server.calls[0];
    expect(first.next).toBe((refused?.end ?? 0) + HOUR);
    // A new worker ten minutes later asks nothing, and says when it may.
    clock.time += 10 * MINUTE;
    const second = await clock.run(runSlice(db, { steps: [WIKI_META], clock, send: server.send }));
    expect(server.calls).toHaveLength(1);
    expect(second.next).toBe((refused?.end ?? 0) + HOUR);
    const stored = await read(db, ['meta'], (tx) => tx.objectStore('meta').get(hostMeta('it.wikipedia.org')));
    expect(stored?.value).toMatchObject({ pausedUntil: (refused?.end ?? 0) + HOUR, strikes: 1 });
  });
});

describe('attempts', () => {
  it('tries a failing job 6 times with growing waits, then fails it for good, until Retry', async () => {
    const db = await fresh();
    await visit(db, [it_(1)]);
    const clock = new FakeClock(T0);
    const server = new FakeServer(clock);
    server.answer = () => ({ kind: 'error', status: 500, reason: 'HTTP 500' });
    await drain(db, clock, server, [WIKI_META]);

    const calls = server.calls;
    expect(calls).toHaveLength(MAX_ATTEMPTS);
    for (let i = 1; i < calls.length; i++) {
      expect((calls[i]?.start ?? 0) - (calls[i - 1]?.end ?? Infinity), `wait before try ${String(i + 1)}`).toBeGreaterThanOrEqual(backoff(i));
    }
    const [failed] = await jobs(db);
    expect(failed).toMatchObject({ state: 'failed', attempts: MAX_ATTEMPTS, error: 'HTTP 500', version: 1 });
    expect(await queueStatus(db)).toMatchObject({ waiting: 0, failedCount: 1, failed: [{ key: keyOf(it_(1)), step: 'wiki-meta', title: 'Prova 1', error: 'HTTP 500' }] });

    // A later slice leaves it alone; the owner's Retry queues it with all its attempts.
    clock.time += DAY;
    await drain(db, clock, server, [WIKI_META]);
    expect(server.calls).toHaveLength(MAX_ATTEMPTS);
    server.answer = () => ({ kind: 'ok', status: 200, text: '{}' });
    expect(await retryFailed(db)).toBe(1);
    expect(await queueStatus(db)).toMatchObject({ waiting: 1, failedCount: 0 });
    await drain(db, clock, server, [WIKI_META]);
    expect(server.calls).toHaveLength(MAX_ATTEMPTS + 1);
    const [done] = await jobs(db);
    expect(done).toMatchObject({ state: 'done', attempts: 0 });
    expect(done?.error).toBeUndefined();
    expect(await queueStatus(db)).toMatchObject({ waiting: 0, done: 1, failedCount: 0 });
  });

  it('fails a job at once when its step says trying again is pointless, and tries again when the step throws', async () => {
    const db = await fresh();
    await visit(db, [it_(1), it_(2)]);
    const clock = new FakeClock(T0);
    const server = new FakeServer(clock);
    const missing = keyOf(it_(1));
    let throws = 1;
    const step: Step = {
      ...lookup('wiki-meta', wikiHost, { outcome: (key) => (key === missing ? { kind: 'failed', reason: 'No such page' } : { kind: 'done' }) }),
    };
    const flaky: Step = {
      ...step,
      async run(batch, context) {
        if (batch[0]?.key !== missing && throws-- > 0) throw new Error('The answer could not be read');
        return step.run(batch, context);
      },
    };
    await drain(db, clock, server, [flaky]);
    const byKey = new Map((await jobs(db)).map((job) => [job.key, job]));
    expect(byKey.get(missing)).toMatchObject({ state: 'failed', attempts: 0, error: 'No such page' });
    expect(byKey.get(keyOf(it_(2)))).toMatchObject({ state: 'done', attempts: 0 });
    expect(server.asked().get(missing)).toBe(1);
  });
});

describe('resuming', () => {
  it('loses nothing when the worker is stopped in the middle, runs no finished job again, and keeps the spacing', async () => {
    const db = await fresh();
    const pages = Array.from({ length: 20 }, (_, i) => it_(i + 1));
    await visit(db, pages);
    const clock = new FakeClock(T0);
    const server = new FakeServer(clock);
    const stop = new AbortController();
    server.onCall = () => {
      if (server.calls.length === 8) stop.abort(new Error('the browser stopped the worker'));
    };
    const stopped = await clock.run(runSlice(db, { steps: [WIKI_META], clock, send: server.send, signal: stop.signal }));
    expect(stopped.off).toBe(false);
    const inFlight = server.calls[7];
    expect(inFlight?.aborted).toBe(true);
    expect((await jobs(db)).filter((job) => job.state === 'done')).toHaveLength(7);

    // The next worker starts at once.
    server.onCall = () => undefined;
    clock.time += 10;
    await drain(db, clock, server, [WIKI_META]);
    expect((await jobs(db)).every((job) => job.state === 'done')).toBe(true);
    const asked = server.asked();
    expect([...asked.keys()].sort()).toEqual(pages.map(keyOf).sort());
    // Only the job in flight at the stop was asked twice.
    expect([...asked].filter(([, n]) => n > 1)).toEqual([[inFlight?.keys[0], 2]]);
    // The new worker waited the spacing after the request the old one had started.
    expect((server.calls[8]?.start ?? 0) - (inFlight?.start ?? Infinity)).toBeGreaterThanOrEqual(1000);
  });

  it('works in slices: each ends on time and says when to go on, and the next one does', async () => {
    const db = await fresh();
    await visit(db, Array.from({ length: 12 }, (_, i) => it_(i + 1)));
    const clock = new FakeClock(T0);
    const server = new FakeServer(clock);
    const first = await clock.run(runSlice(db, { steps: [WIKI_META], clock, send: server.send, length: 5 * SECOND }));
    const inFirst = server.calls.length;
    expect(inFirst).toBeGreaterThan(1);
    expect(inFirst).toBeLessThan(12);
    expect(server.calls.every((call) => call.start < T0 + 5 * SECOND)).toBe(true);
    expect(first.next).toBeDefined();
    expect(first.next ?? Infinity).toBeLessThan(clock.now() + 5 * SECOND);
    await drain(db, clock, server, [WIKI_META], 5 * SECOND);
    expect(server.calls).toHaveLength(12);
    expectSpaced(server.calls, 1000);
  });
});

describe('a step that saves the end of its job itself', () => {
  it('has its job left as it finds it: queued again by another step meanwhile, it runs again', async () => {
    const db = await fresh();
    await visit(db, [treccani(1)]);
    const clock = new FakeClock(T0);
    const server = new FakeServer(clock);
    let runs = 0;
    const saving: Step = {
      step: 'concept',
      version: 1,
      host: treccaniHost,
      async run(picked, context) {
        runs++;
        await context.request({ url: 'https://www.treccani.it/enciclopedia/voce-1/' });
        await write(db, ['jobs'], async (tx) => {
          for (const job of picked) {
            const stored = await tx.objectStore('jobs').get([job.key, job.step]);
            if (stored !== undefined) await tx.objectStore('jobs').put({ ...stored, state: 'done', version: 1, doneAt: clock.now() });
          }
        });
        // Another step queues the job again before the queue settles this run, the first time.
        if (runs === 1) {
          await write(db, ['jobs'], async (tx) => {
            for (const job of picked) await tx.objectStore('jobs').put({ ...job, state: 'waiting', attempts: 0, notBefore: 0 });
          });
        }
        return new Map(picked.map((job) => [job.key, { kind: 'saved' } as const]));
      },
    };
    await drain(db, clock, server, [saving]);
    expect(runs).toBe(2);
    expect((await jobs(db)).map((job) => job.state)).toEqual(['done']);
  });
});

describe('versions and planning', () => {
  it('runs a finished step again only when its version is raised', async () => {
    const db = await fresh();
    await visit(db, [it_(1), it_(2)]);
    const clock = new FakeClock(T0);
    const server = new FakeServer(clock);
    await drain(db, clock, server, [WIKI_META]);
    expect(server.calls).toHaveLength(2);
    clock.time += HOUR;
    await drain(db, clock, server, [WIKI_META]);
    expect(server.calls).toHaveLength(2);
    await drain(db, clock, server, [lookup('wiki-meta', wikiHost, { version: 2 })]);
    expect(server.calls).toHaveLength(4);
    expect((await jobs(db)).map((job) => [job.state, job.version])).toEqual([
      ['done', 2],
      ['done', 2],
    ]);
  });

  it('gives new pages their jobs and drops the jobs of a removed page; a host outside the allow-list gets none', async () => {
    const db = await fresh();
    await visit(db, [it_(1), it_(2), treccani(1)]);
    const clock = new FakeClock(T0);
    const server = new FakeServer(clock);
    const elsewhere = lookup('concept', (page) => (page.site === 'treccani' ? 'example.org' : undefined));
    await drain(db, clock, server, [WIKI_META, elsewhere]);
    expect((await jobs(db)).map((job) => job.key).sort()).toEqual([keyOf(it_(1)), keyOf(it_(2))].sort());

    await removePage(db, keyOf(it_(1)));
    await visit(db, [it_(3)], T0);
    await drain(db, clock, server, [WIKI_META, elsewhere]);
    expect((await jobs(db)).map((job) => job.key).sort()).toEqual([keyOf(it_(2)), keyOf(it_(3))].sort());
    expect(server.calls).toHaveLength(3);
  });

  it('fails a job whose step asks a host other than its own lane, without sending it', async () => {
    const db = await fresh();
    await visit(db, [it_(1)]);
    const clock = new FakeClock(T0);
    const server = new FakeServer(clock);
    const stray: Step = {
      ...WIKI_META,
      run: async (_jobs, context) => {
        await context.request({ url: 'https://www.ilpost.it/' });
        return new Map();
      },
    };
    await drain(db, clock, server, [stray]);
    expect(server.calls).toEqual([]);
    expect(await jobs(db)).toMatchObject([{ state: 'failed', error: 'Enrichment may not ask https://www.ilpost.it/' }]);
  });
});

describe('the switch "look pages up online"', () => {
  it('sends nothing while it is off', async () => {
    const db = await fresh();
    await visit(db, [it_(1)]);
    await saveSettings(db, { lookups: false });
    const clock = new FakeClock(T0);
    const server = new FakeServer(clock);
    expect(await drain(db, clock, server, [WIKI_META])).toEqual({ next: undefined, off: true });
    expect(server.calls).toEqual([]);
  });

  it('stops the queue at once when turned off, the request in flight included, and turned on it goes on', async () => {
    const db = await fresh();
    await visit(db, [1, 2, 3].map(it_));
    const clock = new FakeClock(T0);
    const server = new FakeServer(clock);
    // The answer never comes: only cancelling ends the request.
    server.latency = undefined;
    server.onCall = () => {
      void saveSettings(db, { lookups: false });
    };
    expect(await clock.run(runSlice(db, { steps: [WIKI_META], clock, send: server.send }))).toEqual({ next: undefined, off: true });
    expect(server.calls).toHaveLength(1);
    expect(server.calls[0]?.aborted).toBe(true);
    expect((await jobs(db)).every((job) => job.state === 'waiting' && job.attempts === 0)).toBe(true);

    server.latency = 200;
    server.onCall = () => undefined;
    await saveSettings(db, { lookups: true });
    await drain(db, clock, server, [WIKI_META]);
    expect((await jobs(db)).every((job) => job.state === 'done')).toBe(true);
    expect(server.asked().get(server.calls[0]?.keys[0] ?? '')).toBe(2);
  });

  it('is also checked before each request, so a change the worker did not hear of still stops it', async () => {
    const db = await fresh();
    await visit(db, [1, 2, 3].map(it_));
    const clock = new FakeClock(T0);
    const server = new FakeServer(clock);
    server.onCall = () => {
      void saveSettings(db, { lookups: false });
    };
    // No channel: the worker hears of no change at all.
    vi.stubGlobal('BroadcastChannel', undefined);
    try {
      expect(await clock.run(runSlice(db, { steps: [WIKI_META], clock, send: server.send }))).toEqual({ next: undefined, off: true });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(server.calls).toHaveLength(1);
    // Not heard of, the request in flight ran to its end; the next one was never sent.
    expect(server.calls[0]?.aborted).toBeUndefined();
    expect((await jobs(db)).filter((job) => job.state === 'done')).toHaveLength(1);
  });
});
