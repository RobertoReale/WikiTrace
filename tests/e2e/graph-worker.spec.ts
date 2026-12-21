// The graph worker on the `large` archive (PLAN.md task 4.4, BRIEF.md section 12), in the built
// extension: the first positions arrive within 5 s (the median of five opens with no saved
// positions), cancelling stops the work within 500 ms, a
// second open comes from the cache, a forced crash shows Retry and Retry works, and no task of the
// page's thread takes over 200 ms while the worker runs, with no renderer attached.
//
// The archive is stored and driven by bundles evaluated in extension pages (graph-fill.ts,
// graph-harness.tsx): the extension carries no test hook. The crash is forced from outside, by an
// uncaught error thrown inside the worker through DevTools.
//
// One test, in steps: storing `large` takes about half a minute, and every step needs it. As in
// record.spec.ts, the browser is closed after storing it and reopened on the same profile, so the
// worker reads the archive as a browser started on an existing archive does, not one still
// holding tens of thousands of writes it has just made.

import type { BrowserContext, Page, Worker } from '@playwright/test';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GraphFill } from './graph-fill';
import type { GraphEvent, GraphHarness } from './graph-harness';
import { built, expect, root, serviceWorkerOf, test } from './harness';

const FIRST_POSITIONS_MS = 5000;
/**
 * Opens with no saved positions whose median is held to the budget. Over about thirty opens on the
 * owner's machine, the time ranged from 3.2 to 7.5 s around a median of about 4.3 s. Reading the
 * archive took 1.6 to 4.8 s, and in the slow opens the building and clustering slowed as much.
 * One open measures the machine's load as much as the code; record.spec.ts holds a median to its
 * budget for the same reason.
 */
const SAMPLES = 5;
const CANCEL_MS = 500;
/** A terminated worker's thread is gone once its heap is torn down: 0.1 s for a small one, 1.5 s or more for a whole layout's. */
const TEARDOWN_TIMEOUT = 10_000;
const LONGEST_TASK_MS = 200;
/** A whole layout of `large` takes about half a minute, with a slow machine's margin. */
const LAYOUT_TIMEOUT = 180_000;

interface Global {
  graphFill: GraphFill;
  graphHarness: GraphHarness;
}

async function bundle(file: string): Promise<string> {
  const result = await build({
    entryPoints: [join(root, 'tests', 'e2e', file)],
    bundle: true,
    write: false,
    format: 'iife',
    target: 'chrome120',
    logLevel: 'warning',
  });
  const code = result.outputFiles[0]?.text;
  if (code === undefined) throw new Error(`esbuild wrote no bundle of ${file}`);
  return code;
}

/** A dashboard tab, once it has read the archive's counts, with the harness in place of its shell. */
async function openHarness(context: BrowserContext, extensionId: string, code: string): Promise<Page> {
  const page = await context.newPage();
  // On a tab that builds no graph: the Map, which the dashboard opens on, would start a graph
  // worker of its own next to the harness's, and its work would be measured with the harness's.
  await page.goto(`chrome-extension://${extensionId}/dashboard.html#/import`);
  // Its own reading of the archive is over before anything is measured.
  await expect(page.getByRole('list', { name: 'Pages and visits per site' })).toBeVisible({ timeout: 30_000 });
  await page.evaluate(code);
  return page;
}

function events(page: Page): Promise<GraphEvent[]> {
  return page.evaluate(() => (globalThis as unknown as Global).graphHarness.events());
}

/**
 * Waits for the last `failed` event, or for the first event of another `type` after it (after a
 * Retry, the answers to the build asked for again), and returns it.
 */
async function waitFor<T extends GraphEvent['type']>(page: Page, type: T, timeout: number): Promise<Extract<GraphEvent, { type: T }>> {
  let found: GraphEvent | undefined;
  await expect
    .poll(
      async () => {
        const log = await events(page);
        const failed = log.findLastIndex((event) => event.type === 'failed');
        found = type === 'failed' ? log[failed] : log.slice(failed + 1).find((event) => event.type === type);
        // On a timeout, the last event says what happened instead.
        const last = log.at(-1);
        return found ? 'found' : `still waiting; last event: ${JSON.stringify(last)}`;
      },
      { message: `a "${type}" event`, timeout, intervals: [50] },
    )
    .toBe('found');
  return found as Extract<GraphEvent, { type: T }>;
}

/** The page's tasks of more than `LONGEST_TASK_MS` since `from`. */
async function longTasksSince(page: Page, from: number): Promise<{ longest: number; over: number[] }> {
  const tasks = await page.evaluate(() => (globalThis as unknown as Global).graphHarness.longTasks());
  const since = tasks.filter((task) => task.start + task.duration >= from);
  const longest = Math.max(0, ...since.map((task) => task.duration));
  return { longest, over: since.filter((task) => task.duration > LONGEST_TASK_MS).map((task) => Math.round(task.duration)) };
}

function graphWorker(page: Page): Worker {
  const worker = page.workers().find((candidate) => candidate.url().endsWith('/graph-worker.js'));
  if (!worker) throw new Error('No graph worker runs in the page');
  return worker;
}

async function extensionIdOf(context: BrowserContext): Promise<string> {
  return new URL((await serviceWorkerOf(context)).url()).host;
}

test('the graph worker on the large archive: first positions in 5 s, cancel in 500 ms, the cache, Retry after a crash, a free page thread', async ({ bench }) => {
  test.setTimeout(600_000);
  const [fillCode, harnessCode] = await Promise.all([bundle('graph-fill.ts'), bundle('graph-harness.tsx')]);
  const profile = mkdtempSync(join(tmpdir(), 'wikitrace-graph-'));
  let context: BrowserContext | undefined;
  try {
    await test.step('store the large archive, then reopen the browser on it', async () => {
      const filling = await bench.launch(built, profile);
      const page = await filling.newPage();
      await page.goto(`chrome-extension://${await extensionIdOf(filling)}/dashboard.html`);
      await page.evaluate(fillCode);
      const filled = await page.evaluate(() => (globalThis as unknown as Global).graphFill.fill());
      console.log(`stored ${String(filled.pages)} pages, ${String(filled.visits)} visits and ${String(filled.facts)} facts in ${filled.took.toFixed(0)} ms`);
      await filling.close();
    });
    context = await bench.launch(built, profile);
    await measure(context, await extensionIdOf(context), harnessCode);
  } finally {
    // Closed first: an open browser holds the profile's files.
    await context?.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
});

/** Every step after the archive is stored, in the reopened browser. */
async function measure(context: BrowserContext, extensionId: string, harnessCode: string): Promise<void> {
  await test.step(`with no saved positions, the first positions arrive within 5 s: the median of ${String(SAMPLES)} opens`, async () => {
    const times: number[] = [];
    for (let i = 0; i < SAMPLES; i++) {
      const page = await openHarness(context, extensionId, harnessCode);
      await page.evaluate(() => { (globalThis as unknown as Global).graphHarness.build({}); });
      const first = await waitFor(page, 'positions', 30_000);
      const log = await events(page);
      const requested = log[0]?.at ?? 0;
      expect(log.some((event) => event.type === 'graph' && event.cached)).toBe(false);
      expect(first.length).toBe(20_000);
      times.push(first.at - requested);
      expect((await longTasksSince(page, requested)).over).toEqual([]);
      // Its worker gone before the next open: one still tearing down hundreds of megabytes would slow it.
      const closed = graphWorker(page).waitForEvent('close', { timeout: 30_000 });
      await page.evaluate(() => { (globalThis as unknown as Global).graphHarness.dispose(); });
      await closed;
      await page.close();
    }
    const median = [...times].sort((a, b) => a - b)[(SAMPLES - 1) / 2] ?? Infinity;
    console.log(`first positions with no saved positions: median ${median.toFixed(0)} ms of ${times.map((ms) => ms.toFixed(0)).join(', ')} ms`);
    expect(median).toBeLessThan(FIRST_POSITIONS_MS);
  });

  let firstFinal: number[] = [];
  await test.step('a first open lays the whole graph out, reporting progress, with no long task on the page', async () => {
    const page = await openHarness(context, extensionId, harnessCode);
    await page.evaluate(() => { (globalThis as unknown as Global).graphHarness.build({}); });
    const first = await waitFor(page, 'positions', 30_000);
    const done = await waitFor(page, 'done', LAYOUT_TIMEOUT);
    const log = await events(page);
    const requested = log[0]?.at ?? 0;
    const graph = log.find((event) => event.type === 'graph');
    const positions = log.filter((event) => event.type === 'positions');
    const tasks = await longTasksSince(page, requested);
    const stages = log.flatMap((event) => (event.type === 'progress' ? [`${event.stage} ${(event.at - requested).toFixed(0)}`] : []));
    console.log(
      `first open: stages at ${stages.join(', ')} ms; graph of ${String(graph?.type === 'graph' ? graph.nodes : 0)} subjects and ${String(graph?.type === 'graph' ? graph.edges : 0)} edges at ${((graph?.at ?? 0) - requested).toFixed(0)} ms, ` +
        `first positions at ${(first.at - requested).toFixed(0)} ms, ${String(positions.length)} position reports, done at ${(done.at - requested).toFixed(0)} ms, ` +
        `longest page task ${tasks.longest.toFixed(0)} ms`,
    );
    expect(graph?.type === 'graph' && graph.cached).toBe(false);
    expect(graph?.type === 'graph' && graph.nodes).toBe(10_000);
    expect(first.length).toBe(20_000);
    // Progress about four times a second, not only the first and the last positions.
    expect(positions.length).toBeGreaterThan(10);
    expect(done.cached).toBe(false);
    expect(tasks.over).toEqual([]);
    firstFinal = await page.evaluate(() => (globalThis as unknown as Global).graphHarness.finalPositions());
    expect(firstFinal).toHaveLength(20_000);
    await page.close();
  });

  const page = await openHarness(context, extensionId, harnessCode);
  await test.step('a second open comes from the cache: the same graph and positions, without a layout', async () => {
    await page.evaluate(() => { (globalThis as unknown as Global).graphHarness.build({}); });
    const done = await waitFor(page, 'done', 60_000);
    const log = await events(page);
    const requested = log[0]?.at ?? 0;
    const tasks = await longTasksSince(page, requested);
    const positions = log.filter((event) => event.type === 'positions');
    console.log(`second open: from the cache in ${(done.at - requested).toFixed(0)} ms, longest page task ${tasks.longest.toFixed(0)} ms`);
    expect(done.cached).toBe(true);
    expect(log.some((event) => event.type === 'progress' && event.stage === 'building')).toBe(false);
    expect(positions).toHaveLength(1);
    expect(await page.evaluate(() => (globalThis as unknown as Global).graphHarness.finalPositions())).toEqual(firstFinal);
    expect(tasks.over).toEqual([]);
  });

  // Other filters: a build the cache does not have.
  const filters = { edgeTypes: ['trail', 'link', 'about'] as const };
  await test.step('cancelling stops the work within 500 ms', async () => {
    await page.evaluate((asked) => { (globalThis as unknown as Global).graphHarness.build({ edgeTypes: [...asked.edgeTypes] }); }, filters);
    await waitFor(page, 'positions', 30_000);
    const worker = graphWorker(page);
    let closedAt: number | undefined;
    const started = Date.now();
    worker.once('close', () => { closedAt = Date.now(); });
    const { how, took } = await page.evaluate(() => (globalThis as unknown as Global).graphHarness.cancel());
    console.log(`cancel: ${how} in ${took.toFixed(0)} ms`);
    expect(took).toBeLessThan(CANCEL_MS);
    // Stopped by itself, it said so; terminated, the worker is gone.
    if (how === 'terminated') {
      await expect.poll(() => closedAt, { timeout: TEARDOWN_TIMEOUT }).toBeDefined();
      console.log(`the terminated worker's thread was gone ${String((closedAt ?? 0) - started)} ms after the cancel`);
    }
    const log = await events(page);
    expect(log.some((event) => event.type === 'done' || event.type === 'failed')).toBe(false);
  });

  await test.step('a forced crash shows Retry, and Retry builds the graph', async () => {
    await page.evaluate((asked) => { (globalThis as unknown as Global).graphHarness.build({ edgeTypes: [...asked.edgeTypes] }); }, filters);
    await waitFor(page, 'positions', 30_000);
    const requested = (await events(page))[0]?.at ?? 0;
    const worker = graphWorker(page);
    const closed = worker.waitForEvent('close');
    await worker.evaluate(() => {
      setTimeout(() => {
        throw new Error('Forced crash');
      }, 0);
    });
    const failed = await waitFor(page, 'failed', 30_000);
    expect(failed.message).toContain('Forced crash');
    await closed;
    const toast = page.locator('.toast', { hasText: 'The graph could not be built' });
    await expect(toast).toContainText('Forced crash');
    await toast.getByRole('button', { name: 'Retry' }).click();
    await expect(toast).toHaveCount(0);

    const first = await waitFor(page, 'positions', 30_000);
    const done = await waitFor(page, 'done', LAYOUT_TIMEOUT);
    const log = await events(page);
    const graph = log.findLast((event) => event.type === 'graph');
    expect(graph?.type === 'graph' && graph.nodes).toBe(10_000);
    expect(first.length).toBe(20_000);
    expect(done.cached).toBe(false);
    expect(graphWorker(page)).not.toBe(worker);
    const tasks = await longTasksSince(page, requested);
    console.log(`after Retry: done in ${(done.at - failed.at).toFixed(0)} ms, longest page task ${tasks.longest.toFixed(0)} ms`);
    expect(tasks.over).toEqual([]);
  });
  await page.close();
}
