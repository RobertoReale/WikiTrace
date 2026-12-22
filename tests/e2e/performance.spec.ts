// Speed and endurance (PLAN.md task 5.6, BRIEF.md section 12): every budget of the graph, asserted
// on the `large` archive in the built extension, in Explore as the owner opens it, with the numbers
// printed; then opening and closing the graph 20 times while watching the heap; then an archive of
// 20,000 subjects and over 100,000 candidate edges, on which the caps must hold and the page stay
// usable. docs/performance.md keeps the numbers.
//
// Times are measured in the page, from the start of its navigation or from the click that opens
// Explore, by a probe each page gets before its own scripts run: a PerformanceObserver of long
// tasks, a MutationObserver of the graph's status, and a count of what WebGL is asked to draw.
// The graph counts as visible at the frame painted once both have happened: the status says how
// many subjects it holds, and a draw call has drawn them by the thousand.
//
// One test per archive, in steps: storing `large` takes about half a minute, and every step needs
// it. As in graph-worker.spec.ts, the browser is closed after storing it and reopened on the same
// profile, so Explore reads the archive as a browser started on an existing archive does.

import type { BrowserContext, CDPSession, Page, Worker } from '@playwright/test';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildGraph } from '../../src/graph/build';
import { GRAPH_PARAMS } from '../../src/graph/params';
import { generateArchive } from '../fixtures/archive';
import type { GraphFill } from './graph-fill';
import { built, expect, root, serviceWorkerOf, test, type Bench } from './harness';

// The budgets of BRIEF.md section 12.
const SAVED_VISIBLE_MS = 2500;
const FIRST_USABLE_MS = 5000;
const PAN_FRAME_MS = 33;
const LONGEST_TASK_MS = 500;
const HEAP_GROWTH = 0.2;
const CYCLES = 20;

/**
 * Opens whose median is held to a budget of time. One open measures the machine's load as much as
 * the code: graph-worker.spec.ts saw the worker's first positions range from 3.2 to 7.5 s around a
 * median of 4.3 s over some thirty opens. record.spec.ts holds a median for the same reason.
 */
const SAMPLES = 5;
/** The archive of the caps: twice the subjects of the cap, and over 100,000 candidate edges. */
const BEYOND_CAPS = 20_000;
const CANDIDATE_EDGES_MIN = 100_000;
/** A whole layout of `large` takes about half a minute, with a slow machine's margin. */
const LAYOUT_TIMEOUT = 180_000;
/** Mouse moves of one pan: each is handled in a frame of its own, so the pan lasts some two seconds. */
const PAN_STEPS = 120;

interface Global {
  graphFill: GraphFill;
  perfProbe: Probe;
}

interface Probe {
  longTasks: { start: number; duration: number }[];
  /** Each new text of the graph's status, and when it was written. */
  statuses: { at: number; text: string }[];
  /** When the graph was on screen, each time it came: said in the status, drawn, and painted. */
  drawn: number[];
  /** Each animation frame's time while recording, with `drawnFrames` then; else undefined. */
  frames: { at: number; drawn: number }[] | undefined;
  /** How many frames drew the graph since the page opened. */
  drawnFrames: number;
}

/** Installed in every page before its own scripts. Serialised by Playwright: it uses nothing from outside. */
function installProbe(): void {
  const probe: Probe = { longTasks: [], statuses: [], drawn: [], frames: undefined, drawnFrames: 0 };
  (globalThis as unknown as { perfProbe: Probe }).perfProbe = probe;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) probe.longTasks.push({ start: entry.startTime, duration: entry.duration });
  }).observe({ type: 'longtask', buffered: true });

  // "10,000 subjects · 44,937 connections", or "Showing 10,000 of 20,000 subjects · …".
  const holds = /subjects? · [\d,]+ /;
  let last = '';
  let said = false;
  let pictured = false;
  const both = (): void => {
    if (!said || !pictured) return;
    // The frame after the next begins once the one that shows both is painted.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        probe.drawn.push(performance.now());
      });
    });
  };
  new MutationObserver(() => {
    const text = document.querySelector('.graph-status')?.textContent ?? '';
    if (text === last) return;
    last = text;
    probe.statuses.push({ at: performance.now(), text });
    const says = holds.test(text);
    if (says === said) return;
    said = says;
    // Leaving the graph: the next one must be drawn again to count.
    if (!said) pictured = false;
    both();
  }).observe(document, { childList: true, subtree: true, characterData: true });

  // Sigma draws all its subjects, and all its edges, with one instanced call each.
  const prototype = WebGL2RenderingContext.prototype;
  const draw = Reflect.get<WebGL2RenderingContext, 'drawArraysInstanced'>(prototype, 'drawArraysInstanced');
  let counted = false;
  prototype.drawArraysInstanced = function (mode, first, count, instances) {
    draw.call(this, mode, first, count, instances);
    if (instances < 1000) return;
    if (!counted) {
      counted = true;
      probe.drawnFrames += 1;
      queueMicrotask(() => {
        counted = false;
      });
    }
    if (pictured) return;
    pictured = true;
    both();
  };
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

async function extensionIdOf(context: BrowserContext): Promise<string> {
  return new URL((await serviceWorkerOf(context)).url()).host;
}

function probeOf(page: Page): Promise<Probe> {
  return page.evaluate(() => (globalThis as unknown as Global).perfProbe);
}

function graphWorkerOf(page: Page): Worker | undefined {
  return page.workers().find((worker) => worker.url().endsWith('/graph-worker.js'));
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return Infinity;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[middle] ?? Infinity) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

function ms(values: readonly number[]): string {
  return values.map((value) => value.toFixed(0)).join(', ');
}

/** The longest of the page's tasks that ended after `from`, in ms; 0 when none was long. */
function longestSince(probe: Probe, from: number): number {
  return Math.max(0, ...probe.longTasks.filter((task) => task.start + task.duration >= from).map((task) => task.duration));
}

/** Stores `preset` in a browser of its own on `profile`, and closes it. */
async function store(bench: Bench, profile: string, fillCode: string, preset: 'large' | number): Promise<void> {
  const filling = await bench.launch(built, profile);
  try {
    const page = await filling.newPage();
    await page.goto(`chrome-extension://${await extensionIdOf(filling)}/dashboard.html#/import`);
    await page.evaluate(fillCode);
    const filled = await page.evaluate((asked) => (globalThis as unknown as Global).graphFill.fill(asked), preset);
    console.log(`stored ${String(filled.pages)} pages, ${String(filled.visits)} visits and ${String(filled.facts)} facts in ${filled.took.toFixed(0)} ms`);
  } finally {
    await filling.close();
  }
}

/** A new tab on Explore; resolves once the graph is drawn, with the time from the navigation's start. */
async function openExplore(context: BrowserContext, extensionId: string): Promise<{ page: Page; visible: number }> {
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto(`chrome-extension://${extensionId}/dashboard.html#/explore`);
  await expect.poll(async () => (await probeOf(page)).drawn.length, { message: 'the graph is drawn', timeout: 60_000, intervals: [50] }).toBeGreaterThan(0);
  const visible = (await probeOf(page)).drawn[0] ?? Infinity;
  return { page, visible };
}

/** Closes `page`, and waits for its graph worker to be gone: one still tearing down hundreds of megabytes would slow the next open. */
async function closeTab(page: Page): Promise<void> {
  const worker = graphWorkerOf(page);
  const closed = worker?.waitForEvent('close', { timeout: 30_000 });
  await page.close();
  await closed;
}

/** Whether the graph's layout has its final positions: the progress is gone from the status. */
async function laidOut(page: Page): Promise<void> {
  await expect(page.locator('.graph-progress')).toHaveCount(0, { timeout: LAYOUT_TIMEOUT });
}

/** Whether a finished layout is saved: the worker writes the graph's record in `derived` once it is done. */
async function cacheWritten(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            new Promise<number>((resolve, reject) => {
              const opening = indexedDB.open('wikitrace');
              opening.onerror = () => { reject(opening.error ?? new Error('the archive did not open')); };
              opening.onsuccess = () => {
                const db = opening.result;
                const counting = db.transaction('derived').objectStore('derived').count('graph');
                counting.onsuccess = () => {
                  db.close();
                  resolve(counting.result);
                };
                counting.onerror = () => {
                  db.close();
                  reject(counting.error ?? new Error('the cache could not be counted'));
                };
              };
            }),
        ),
      { message: 'the layout is saved', timeout: 60_000 },
    )
    .toBe(1);
}

/**
 * Drags the camera across the graph from an empty corner (a subject dragged would be pinned
 * instead) and returns the durations of the frames that drew the graph meanwhile, of how many
 * frames in all, and how far a cluster's name moved. Frames that draw nothing are quick whatever
 * the graph costs, and the browser makes more of them than the mouse moves: they are left out.
 */
async function pan(page: Page): Promise<{ frames: number[]; all: number; moved: number }> {
  const box = await page.locator('.graph-canvas').boundingBox();
  if (!box) throw new Error('the graph has no box');
  const name = page.locator('.cluster-name:visible').first();
  const before = await name.boundingBox();
  const start = { x: box.x + 12, y: box.y + box.height - 12 };
  const end = { x: start.x + box.width / 3, y: start.y - box.height / 3 };
  await page.mouse.move(start.x, start.y);
  await page.evaluate(() => {
    const probe = (globalThis as unknown as Global).perfProbe;
    probe.frames = [];
    const tick = (time: number): void => {
      if (!probe.frames) return;
      probe.frames.push({ at: time, drawn: probe.drawnFrames });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: PAN_STEPS });
  await page.mouse.up();
  const times = await page.evaluate(() => {
    const probe = (globalThis as unknown as Global).perfProbe;
    const recorded = probe.frames ?? [];
    probe.frames = undefined;
    return recorded;
  });
  const after = await name.boundingBox();
  const moved = before && after ? Math.hypot(after.x - before.x, after.y - before.y) : 0;
  const frames: number[] = [];
  for (let i = 1; i < times.length; i++) {
    const previous = times[i - 1];
    const next = times[Math.min(i + 1, times.length - 1)];
    const tick = times[i];
    // Sigma's callback of a frame may run before or after this one: a draw on either side counts.
    if (previous && next && tick && next.drawn > previous.drawn) frames.push(tick.at - previous.at);
  }
  return { frames, all: Math.max(0, times.length - 1), moved };
}

/** The page's heap after a collection, in bytes. */
async function heapUsed(cdp: CDPSession): Promise<number> {
  await cdp.send('HeapProfiler.collectGarbage');
  await cdp.send('HeapProfiler.collectGarbage');
  const { usedSize } = await cdp.send('Runtime.getHeapUsage');
  return usedSize;
}

/**
 * The page's heap once it has stopped shrinking: two readings in a row, half a second apart, the
 * second no more than 2 % below the first. A graph just closed can still be held for a moment by a
 * task yet to run (one run read 21 MB before the cycles, then 4.8 MB after the first), and a
 * baseline read then would hide any growth.
 */
async function settledHeap(cdp: CDPSession): Promise<number> {
  let last: number | undefined;
  await expect
    .poll(
      async () => {
        const now = await heapUsed(cdp);
        const settled = last !== undefined && now >= last * 0.98;
        last = now;
        return settled;
      },
      { message: 'the heap settles', timeout: 60_000, intervals: [500] },
    )
    .toBe(true);
  return last ?? Infinity;
}

/** Clicks a link of the views' navigation from inside the page, and returns the click's time. */
function goTo(page: Page, view: 'Explore' | 'Library'): Promise<number> {
  return page.evaluate((name) => {
    const link = [...document.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Views"] a')].find((candidate) => candidate.textContent.trim() === name);
    if (!link) throw new Error(`no link to ${name}`);
    const at = performance.now();
    link.click();
    return at;
  }, view);
}

test('the graph on large: every budget of BRIEF.md section 12, and the heap over 20 opens and closes', async ({ bench }) => {
  test.setTimeout(900_000);
  const fillCode = await bundle('graph-fill.ts');
  const profile = mkdtempSync(join(tmpdir(), 'wikitrace-performance-'));
  let context: BrowserContext | undefined;
  try {
    await test.step('store the large archive, then reopen the browser on it', async () => {
      await store(bench, profile, fillCode, 'large');
    });
    context = await bench.launch(built, profile);
    await context.addInitScript(installProbe);
    const extensionId = await extensionIdOf(context);
    const opened = context;

    await test.step(`with no saved positions, something usable is visible within 5 s: the median of ${String(SAMPLES)} opens`, async () => {
      const times: number[] = [];
      const longest: number[] = [];
      for (let i = 0; i < SAMPLES; i++) {
        const { page, visible } = await openExplore(opened, extensionId);
        const probe = await probeOf(page);
        // Built, not opened from saved positions.
        expect(probe.statuses.some((status) => status.text.startsWith('Placing the subjects'))).toBe(true);
        times.push(visible);
        longest.push(longestSince(probe, 0));
        await closeTab(page);
      }
      console.log(`visible with no saved positions: median ${median(times).toFixed(0)} ms of ${ms(times)} ms; longest task per open ${ms(longest)} ms`);
      expect(median(times)).toBeLessThan(FIRST_USABLE_MS);
      expect(Math.max(...longest)).toBeLessThan(LONGEST_TASK_MS);
    });

    await test.step('a first open lays the whole graph out with no main-thread task over 500 ms, and saves the positions', async () => {
      const { page, visible } = await openExplore(opened, extensionId);
      const started = Date.now();
      await laidOut(page);
      const layout = Date.now() - started;
      await cacheWritten(page);
      const probe = await probeOf(page);
      const longest = longestSince(probe, 0);
      const over = probe.longTasks.filter((task) => task.duration > 200).map((task) => task.duration);
      console.log(`first open: visible at ${visible.toFixed(0)} ms, laid out ${String(layout)} ms later; longest task ${longest.toFixed(0)} ms; tasks over 200 ms: ${ms(over)}`);
      expect(longest).toBeLessThan(LONGEST_TASK_MS);
      await closeTab(page);
    });

    let page: Page | undefined;
    await test.step(`with saved positions, the graph is visible within 2.5 s: the median of ${String(SAMPLES)} opens`, async () => {
      const times: number[] = [];
      const longest: number[] = [];
      for (let i = 0; i < SAMPLES; i++) {
        const tab = await openExplore(opened, extensionId);
        await laidOut(tab.page);
        const probe = await probeOf(tab.page);
        // Opened from the saved positions: never built.
        expect(probe.statuses.some((status) => status.text.startsWith('Finding the connections'))).toBe(false);
        times.push(tab.visible);
        longest.push(longestSince(probe, 0));
        if (i < SAMPLES - 1) await closeTab(tab.page);
        else page = tab.page;
      }
      console.log(`visible with saved positions: median ${median(times).toFixed(0)} ms of ${ms(times)} ms; longest task per open ${ms(longest)} ms`);
      expect(median(times)).toBeLessThan(SAVED_VISIBLE_MS);
      expect(Math.max(...longest)).toBeLessThan(LONGEST_TASK_MS);
    });
    if (!page) throw new Error('no tab left open on the graph');
    const tab = page;

    await test.step('the median frame while panning is within 33 ms', async () => {
      const { frames, all, moved } = await pan(tab);
      console.log(`panning: ${String(all)} frames, ${String(frames.length)} of them drew the graph, median of those ${median(frames).toFixed(1)} ms, longest ${Math.max(...frames).toFixed(1)} ms; a cluster's name moved ${moved.toFixed(0)} px`);
      // The camera moved, not a subject, and the graph was drawn again and again as it did.
      expect(moved).toBeGreaterThan(100);
      expect(frames.length).toBeGreaterThan(30);
      expect(median(frames)).toBeLessThanOrEqual(PAN_FRAME_MS);
    });

    await test.step(`opening and closing the graph ${String(CYCLES)} times grows the heap by at most 20 %`, async () => {
      const cdp = await opened.newCDPSession(tab);
      await goTo(tab, 'Library');
      await expect(tab.locator('canvas')).toHaveCount(0);
      await expect.poll(() => graphWorkerOf(tab), { message: 'the graph worker stops' }).toBeUndefined();
      const before = await settledHeap(cdp);
      const times: number[] = [];
      const heaps: number[] = [];
      for (let i = 0; i < CYCLES; i++) {
        const drawn = (await probeOf(tab)).drawn.length;
        const clicked = await goTo(tab, 'Explore');
        await expect.poll(async () => (await probeOf(tab)).drawn.length, { message: 'the graph is drawn', timeout: 60_000, intervals: [50] }).toBeGreaterThan(drawn);
        await laidOut(tab);
        const probe = await probeOf(tab);
        times.push((probe.drawn[drawn] ?? Infinity) - clicked);
        await goTo(tab, 'Library');
        await expect(tab.locator('canvas')).toHaveCount(0);
        await expect.poll(() => graphWorkerOf(tab), { message: 'the graph worker stops' }).toBeUndefined();
        heaps.push(await settledHeap(cdp));
      }
      const after = heaps.at(-1) ?? Infinity;
      const probe = await probeOf(tab);
      const mb = (bytes: number): string => (bytes / 1048576).toFixed(1);
      console.log(
        `${String(CYCLES)} opens and closes: visible after ${ms(times)} ms (median ${median(times).toFixed(0)}); ` +
          `heap ${mb(before)} MB before, ${heaps.map(mb).join(', ')} MB after each, ${(((after - before) / before) * 100).toFixed(1)} %; longest task ${longestSince(probe, 0).toFixed(0)} ms`,
      );
      expect(after).toBeLessThanOrEqual(before * (1 + HEAP_GROWTH));
      await cdp.detach();
    });
    await tab.close();
  } finally {
    // Closed first: an open browser holds the profile's files.
    await context?.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('20,000 subjects and over 100,000 candidate edges: the caps hold and the page stays usable', async ({ bench }) => {
  test.setTimeout(600_000);
  const fillCode = await bundle('graph-fill.ts');
  const profile = mkdtempSync(join(tmpdir(), 'wikitrace-performance-caps-'));
  let context: BrowserContext | undefined;
  try {
    await test.step(`store an archive of ${String(BEYOND_CAPS)} subjects, then reopen the browser on it`, async () => {
      await store(bench, profile, fillCode, BEYOND_CAPS);
    });
    context = await bench.launch(built, profile);
    await context.addInitScript(installProbe);
    const extensionId = await extensionIdOf(context);
    const { page, visible } = await openExplore(context, extensionId);

    await test.step('the caps hold: 10,000 subjects of 20,000, at most 60,000 connections, and the page says so', async () => {
      const status = (await page.locator('.graph-status').textContent()) ?? '';
      const [, shown, of, edges] = /Showing ([\d,]+) of ([\d,]+) subjects · ([\d,]+) connections/.exec(status) ?? [];
      const count = (text: string | undefined): number => Number(text?.replaceAll(',', '') ?? NaN);
      console.log(`${status}; visible at ${visible.toFixed(0)} ms`);
      expect(count(shown)).toBe(GRAPH_PARAMS.maxNodes);
      expect(count(of)).toBe(BEYOND_CAPS);
      expect(count(edges)).toBeLessThanOrEqual(GRAPH_PARAMS.maxEdges);
      await expect(page.locator('.graph-caps')).toContainText(`The graph holds the 10,000 most visited of 20,000 subjects.`);
    });

    await test.step('the archive holds over 100,000 candidate edges between the subjects shown, of which the page shows the build\'s', async () => {
      // The page says only what it shows. The same archive, built here by the same code, says
      // what the worker started from: the same archive gives the same graph (invariant 6).
      const { counts } = buildGraph(generateArchive({ seed: 1, subjects: BEYOND_CAPS }).archive);
      const total = (byType: Record<string, number>): number => Object.values(byType).reduce((sum, n) => sum + n, 0);
      const candidates = total(counts.edgesFound) - total(counts.edgesOfHiddenSubjects);
      const status = (await page.locator('.graph-status').textContent()) ?? '';
      console.log(
        `beyond the caps: ${String(total(counts.edgesFound))} edges found, ${String(candidates)} between the ${String(counts.shownSubjects)} subjects shown, ` +
          `${String(total(counts.edgesPruned))} pruned, ${String(total(counts.edgesOverCap))} over the cap, ${String(total(counts.edgesShown))} shown`,
      );
      expect(candidates).toBeGreaterThan(CANDIDATE_EDGES_MIN);
      expect(status).toContain(` · ${total(counts.edgesShown).toLocaleString('en')} connections`);
    });

    await test.step('the page stays usable: no main-thread task over 500 ms while it lays out, and panning within 33 ms a frame', async () => {
      const started = Date.now();
      await laidOut(page);
      const layout = Date.now() - started;
      const probe = await probeOf(page);
      const longest = longestSince(probe, 0);
      const { frames, all, moved } = await pan(page);
      console.log(
        `beyond the caps: laid out ${String(layout)} ms after being visible; longest task ${longest.toFixed(0)} ms; ` +
          `panning ${String(all)} frames, ${String(frames.length)} of them drew the graph, median of those ${median(frames).toFixed(1)} ms, a cluster's name moved ${moved.toFixed(0)} px`,
      );
      expect(longest).toBeLessThan(LONGEST_TASK_MS);
      expect(moved).toBeGreaterThan(100);
      expect(frames.length).toBeGreaterThan(30);
      expect(median(frames)).toBeLessThanOrEqual(PAN_FRAME_MS);
    });
    await page.close();
  } finally {
    await context?.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
});
