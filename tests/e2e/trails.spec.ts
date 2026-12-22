// Trails (PLAN.md task 6.2, BRIEF.md section 11) in the built extension, on `large`, the archive
// of BRIEF.md section 12's budgets: the sessions are read as the owner scrolls, newest first, the
// page's thread stays free while they come, and the scroll reaches the oldest session.
//
// The sessions expected are worked out here, in Node, from the same generated archive, with the
// pure split the view uses (`splitSessions`): how many there are and when the oldest one began do
// not depend on the time zone, unlike the folding of one-page sessions by day.

import type { Page } from '@playwright/test';
import { build } from 'esbuild';
import { join } from 'node:path';
import { splitSessions } from '../../src/core/sessions';
import { archivePreset } from '../fixtures/archive';
import type { GraphFill } from './graph-fill';
import { expect, root, test } from './harness';

/**
 * The longest main-thread task allowed while scrolling. BRIEF.md section 12 sets no budget for
 * Trails; 200 ms is where a delay to a scroll or a click starts to be felt, and under the graph's
 * 500 ms for opening and laying out.
 */
const LONGEST_TASK_MS = 200;

/** The most sessions or folds in the page at once, whatever the number read. */
const MAX_IN_PAGE = 100;

interface Global {
  graphFill: GraphFill;
  trailsTasks: { start: number; duration: number }[];
}

async function fillCode(): Promise<string> {
  const result = await build({
    entryPoints: [join(root, 'tests', 'e2e', 'graph-fill.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    target: 'chrome120',
    logLevel: 'warning',
  });
  const code = result.outputFiles[0]?.text;
  if (code === undefined) throw new Error('esbuild wrote no bundle');
  return code;
}

/** Installed in every page before its own scripts: every long task of the page's thread. */
function installProbe(): void {
  const tasks: { start: number; duration: number }[] = [];
  (globalThis as unknown as { trailsTasks: typeof tasks }).trailsTasks = tasks;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) tasks.push({ start: entry.startTime, duration: entry.duration });
  }).observe({ type: 'longtask', buffered: true });
}

function sessionsShown(page: Page): Promise<number> {
  return page.locator('.trails-list').evaluate((element) => Number(element.getAttribute('data-sessions')));
}

test('Trails on large: sessions come as the owner scrolls, the page stays responsive, and the scroll reaches the oldest', async ({ context, extensionId }) => {
  // Storing `large` takes about half a minute; scrolling through two years of sessions some more.
  test.setTimeout(600_000);
  const { archive } = archivePreset('large');
  const expected = splitSessions(archive.visits);
  const oldest = expected[0]?.[0]?.time;
  const newest = expected[expected.length - 1]?.[0]?.time;
  if (oldest === undefined || newest === undefined) throw new Error('large has no visit');
  console.log(`large holds ${String(archive.visits.length)} visits in ${String(expected.length)} sessions`);

  await context.addInitScript(installProbe);
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`chrome-extension://${extensionId}/dashboard.html#/import`);
  await page.evaluate(await fillCode());
  const filled = await page.evaluate(() => (globalThis as unknown as Global).graphFill.fill('large'));
  expect(filled.visits).toBe(archive.visits.length);
  await page.goto(`chrome-extension://${extensionId}/dashboard.html#/trails`);
  const main = page.locator('main');
  const sessions = main.locator('.trails-list > .trail-session');

  await test.step('the newest sessions are shown first, a few at a time, each a tree of visits with times', async () => {
    await expect(sessions.first()).toBeVisible();
    const first = await sessions.first().getAttribute('data-end');
    // The newest visit ends the newest session, or the newest day of one-page sessions.
    expect(Number(first)).toBe(expected[expected.length - 1]?.at(-1)?.time);
    const shown = await sessionsShown(page);
    expect(shown).toBeGreaterThan(0);
    expect(shown).toBeLessThan(expected.length / 10);
    // Steps the archive did not record are marked as inferred somewhere among the sessions shown,
    // and every visit shows its time.
    await expect(main.locator('.trail-node[data-step="recorded"]').first()).toBeAttached();
    // A session of several pages is a tree of all its visits.
    const card = main.locator('.trails-list > article.trail-session').first();
    expect(await card.locator('.trail-node').count()).toBeGreaterThan(1);
    await expect(card.locator('.trail-node time').first()).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}T/);
  });

  await test.step('scrolling to the end reaches the oldest session with the page\'s thread free throughout', async () => {
    const from = await page.evaluate(() => performance.now());
    const started = Date.now();
    let steps = 0;
    let shown = await sessionsShown(page);
    let inferred = 0;
    let most = 0;
    const end = main.locator('.trails-end');
    while ((await end.count()) === 0) {
      await page.evaluate(() => { window.scrollTo(0, document.documentElement.scrollHeight); });
      // More sessions, or the end: the sentinel near the view asks for them by itself.
      await expect.poll(async () => (await end.count()) > 0 || (await sessionsShown(page)) > shown, { timeout: 30_000 }).toBe(true);
      shown = await sessionsShown(page);
      steps++;
      // Only the sessions near the view are in the page; what is there is looked at after each step.
      inferred += await main.locator('.trail-node[data-step="inferred"] .trail-mark').count();
      most = Math.max(most, await sessions.count());
    }
    const took = Date.now() - started;
    await expect(end).toHaveAttribute('data-oldest', String(oldest));
    expect(await sessionsShown(page)).toBe(expected.length);
    // The walks of `large` open links in new tabs that lost their origin: those steps are inferred, and marked.
    expect(inferred).toBeGreaterThan(0);
    // Two years of sessions are read, and the page holds a few dozen of them at a time.
    expect(most).toBeLessThan(MAX_IN_PAGE);
    const tasks = await page.evaluate(async (since) => {
      await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
      return (globalThis as unknown as Global).trailsTasks.filter((task) => task.start + task.duration >= since);
    }, from);
    const longest = Math.max(0, ...tasks.map((task) => task.duration));
    console.log(`scrolled through ${String(expected.length)} sessions in ${String(steps)} steps and ${String(took)} ms, at most ${String(most)} in the page; ${String(tasks.length)} long tasks, the longest ${longest.toFixed(0)} ms`);
    expect(longest).toBeLessThan(LONGEST_TASK_MS);
  });
});
