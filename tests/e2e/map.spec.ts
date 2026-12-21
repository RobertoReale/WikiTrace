// The Map tab (PLAN.md task 5.4, BRIEF.md section 11), in the built extension, on the invented
// `medium` and `large` archives.
//
// The dashboard opens on it. Bubbles never overlap and labels never collide: checked from the
// boxes the browser gives each bubble, each line of each label and the caption of the groups set
// apart. The counts of the bubbles and of the smaller groups listed add up to every subject of the
// archive. It works with the keyboard: Tab moves from bubble to bubble, F2 renames one in place,
// Escape leaves its name alone, Enter opens Explore limited to it. A renamed cluster keeps its
// name after new visits, recorded as live tracking records them, and the rebuild they cause, and
// after a rebuild from nothing.

import type { BrowserContext, Page } from '@playwright/test';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ARCHIVE_PRESETS, type ArchivePreset } from '../fixtures/archive';
import type { GraphFill } from './graph-fill';
import { built, expect, root, serviceWorkerOf, test, type Bench } from './harness';
import type { MapVisits } from './map-visits';

interface Global {
  graphFill: GraphFill;
  mapVisits: MapVisits;
}

/** The graph message of `large` comes after reading, building and clustering: some ten seconds, with a slow machine's margin. */
const MAP_TIMEOUT = 120_000;
/** A whole layout of `large` takes about half a minute; of `medium`, about 8 s. */
const SETTLED_TIMEOUT = 180_000;
const RENAMED = 'Le mie letture di fisica';
/** The longest task the page's thread may run, as in graph-worker.spec.ts: the map is made in the worker. */
const LONGEST_TASK_MS = 200;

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

/** Stores `preset` in a new profile, closing the browser that stored it. */
async function store(bench: Bench, profile: string, preset: ArchivePreset): Promise<void> {
  const fillCode = await bundle('graph-fill.ts');
  const filling = await bench.launch(built, profile);
  try {
    const page = await filling.newPage();
    await page.goto(`chrome-extension://${await extensionIdOf(filling)}/dashboard.html`);
    await page.evaluate(fillCode);
    const filled = await page.evaluate((name) => (globalThis as unknown as Global).graphFill.fill(name), preset);
    console.log(`stored ${String(filled.pages)} pages and ${String(filled.visits)} visits in ${filled.took.toFixed(0)} ms`);
  } finally {
    await filling.close();
  }
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface Drawn {
  id: string;
  size: number;
  label: string;
  circle: Box;
  name: Box;
  count: Box;
  nameText: string;
  countText: string;
}

interface Geometry {
  bubbles: Drawn[];
  caption: Box | undefined;
  /** The smaller groups listed, once the list is open. */
  rest: { id: string; size: number }[];
}

async function geometry(page: Page): Promise<Geometry> {
  return page.evaluate(() => {
    const boxOf = (element: Element | null): Box => {
      if (!element) throw new Error('a part of a bubble is missing');
      const rect = element.getBoundingClientRect();
      return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
    };
    const bubbles = [...document.querySelectorAll('.map-svg a.map-bubble')].map((bubble) => ({
      id: bubble.getAttribute('data-cluster') ?? '',
      size: Number(bubble.getAttribute('data-size')),
      label: bubble.getAttribute('aria-label') ?? '',
      circle: boxOf(bubble.querySelector('circle')),
      name: boxOf(bubble.querySelector('.map-name')),
      count: boxOf(bubble.querySelector('.map-count')),
      nameText: bubble.querySelector('.map-name')?.textContent ?? '',
      countText: bubble.querySelector('.map-count')?.textContent ?? '',
    }));
    const caption = document.querySelector('.map-caption');
    const rest = [...document.querySelectorAll('.map-rest-list a')].map((link) => ({ id: link.getAttribute('data-cluster') ?? '', size: Number(link.getAttribute('data-size')) }));
    return { bubbles, caption: caption ? boxOf(caption) : undefined, rest };
  });
}

const meet = (a: Box, b: Box): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** Every pair of boxes of different bubbles, and the caption with every box: none may meet. */
function collisions(drawn: Geometry): string[] {
  const boxes = drawn.bubbles.flatMap((bubble, at) => [
    { at, what: `bubble of ${bubble.label}`, box: bubble.circle },
    { at, what: `name of ${bubble.label}`, box: bubble.name },
    { at, what: `count of ${bubble.label}`, box: bubble.count },
  ]);
  if (drawn.caption) boxes.push({ at: -1, what: 'caption of the groups set apart', box: drawn.caption });
  const found: string[] = [];
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const [a, b] = [boxes[i], boxes[j]];
      if (a && b && a.at !== b.at && meet(a.box, b.box)) found.push(`${a.what} meets ${b.what}`);
    }
  }
  return found;
}

const statusOf = (page: Page) => page.locator('.map-status');

/** "2,000 subjects in 57 groups": the subjects and the groups. */
async function statusCounts(page: Page): Promise<{ subjects: number; groups: number }> {
  const text = (await statusOf(page).textContent()) ?? '';
  const match = /^([\d,]+) subjects? in ([\d,]+) groups?$/.exec(text);
  if (!match) throw new Error(`the Map's status says "${text}"`);
  return { subjects: Number(match[1]?.replaceAll(',', '')), groups: Number(match[2]?.replaceAll(',', '')) };
}

async function mapShown(page: Page): Promise<void> {
  await expect(statusOf(page)).toHaveText(/ subjects? in [\d,]+ groups?$/, { timeout: MAP_TIMEOUT });
  await expect(page.locator('.map-svg a.map-bubble').first()).toBeVisible();
  // The labels are written and fitted all at once, in the task after the bubbles are painted.
  await expect(page.locator('.map-svg a.map-bubble .map-name').first()).not.toHaveText('');
}

/** Opens the list of smaller groups, if there is one, and checks that every subject is counted once. */
async function countsAddUp(page: Page, subjects: number): Promise<Geometry> {
  const more = page.locator('.map-rest button');
  if ((await more.count()) > 0) {
    if ((await more.getAttribute('aria-expanded')) !== 'true') await more.click();
    await expect(page.getByRole('list', { name: 'Smaller groups' })).toBeVisible();
  }
  const drawn = await geometry(page);
  const status = await statusCounts(page);
  expect(drawn.bubbles.length).toBeLessThanOrEqual(60);
  expect(drawn.bubbles.length + drawn.rest.length).toBe(status.groups);
  expect(new Set([...drawn.bubbles, ...drawn.rest].map((group) => group.id)).size).toBe(status.groups);
  const counted = [...drawn.bubbles, ...drawn.rest].reduce((sum, group) => sum + group.size, 0);
  expect(status.subjects).toBe(subjects);
  expect(counted).toBe(subjects);
  // Each label says its own count.
  for (const bubble of drawn.bubbles) expect(bubble.label.endsWith(`, ${bubble.size.toLocaleString('en')} ${bubble.size === 1 ? 'subject' : 'subjects'}`)).toBe(true);
  return drawn;
}

/** The checks from the boxes: nothing overlaps, every label has text, every bubble a size. */
function expectLaidOut(drawn: Geometry): void {
  expect(drawn.bubbles.length).toBeGreaterThan(1);
  expect(collisions(drawn)).toEqual([]);
  for (const bubble of drawn.bubbles) {
    expect(bubble.circle.right - bubble.circle.left).toBeGreaterThan(5);
    expect(bubble.nameText.length).toBeGreaterThan(0);
    expect(bubble.name.right - bubble.name.left).toBeGreaterThan(0);
  }
  // Area in proportion to subjects, the largest first.
  const [first, second] = drawn.bubbles;
  if (first && second) expect(first.circle.right - first.circle.left).toBeGreaterThanOrEqual(second.circle.right - second.circle.left);
}

async function focusedCluster(page: Page): Promise<string | null> {
  return page.evaluate(() => (document.activeElement?.classList.contains('map-bubble') === true ? document.activeElement.getAttribute('data-cluster') : null));
}

test('the Map on medium: drawn without overlaps, counted in full, used with the keyboard, and a name that lasts', async ({ bench }) => {
  test.setTimeout(420_000);
  const visitsCode = await bundle('map-visits.ts');
  const profile = mkdtempSync(join(tmpdir(), 'wikitrace-map-'));
  let context: BrowserContext | undefined;
  try {
    await test.step('store the medium archive, then reopen the browser on it', async () => {
      await store(bench, profile, 'medium');
    });
    context = await bench.launch(built, profile);
    const extensionId = await extensionIdOf(context);
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 900 });

    let first: Drawn | undefined;
    await test.step('the dashboard opens on the Map: bubbles and labels never meet, and the counts add up to every subject', async () => {
      await page.goto(`chrome-extension://${extensionId}/dashboard.html`);
      await expect(page).toHaveURL(/#\/map$/);
      await expect(page.getByRole('heading', { level: 2 })).toHaveText('Map');
      await mapShown(page);
      const drawn = await countsAddUp(page, ARCHIVE_PRESETS.medium);
      expectLaidOut(drawn);
      console.log(`medium: ${String(drawn.bubbles.length)} bubbles, ${String(drawn.rest.length)} smaller groups listed`);
      first = drawn.bubbles[0];
      // Cached before anything changes, so that the next build starts from these clusters.
      await expect(page.locator('section.map')).toHaveAttribute('data-settled', 'true', { timeout: SETTLED_TIMEOUT });
    });
    if (!first) throw new Error('no bubble drawn');
    const renamed = first;

    await test.step('with the keyboard: Tab from bubble to bubble, F2 renames in place, Escape leaves the name alone', async () => {
      await page.reload();
      await mapShown(page);
      await page.locator('body').click({ position: { x: 1, y: 1 } });
      for (let presses = 0; presses < 40 && (await focusedCluster(page)) === null; presses++) await page.keyboard.press('Tab');
      expect(await focusedCluster(page)).toBe(renamed.id);
      await page.keyboard.press('Tab');
      const second = await focusedCluster(page);
      expect(second).not.toBeNull();
      expect(second).not.toBe(renamed.id);
      await page.keyboard.press('Shift+Tab');
      expect(await focusedCluster(page)).toBe(renamed.id);
      // The bar names the bubble focused, in full: a long name is cut short only on the map.
      await expect(page.locator('.map-bar-name')).toHaveText(renamed.label.replace(/, [\d,]+ subjects?$/, ''));

      await page.keyboard.press('F2');
      const field = page.getByRole('textbox', { name: 'Name of the group' });
      await expect(field).toBeFocused();
      await page.keyboard.type(RENAMED);
      await page.keyboard.press('Enter');
      await expect(field).toHaveCount(0);
      const bubble = page.locator(`.map-svg a.map-bubble[data-cluster="${renamed.id}"]`);
      await expect(bubble).toHaveAttribute('aria-label', `${RENAMED}, ${renamed.countText}`);
      await expect(bubble.locator('.map-name')).toHaveText(RENAMED);
      await expect.poll(() => focusedCluster(page)).toBe(renamed.id);

      await page.keyboard.press('F2');
      await expect(field).toBeFocused();
      await page.keyboard.type('Da non tenere');
      await page.keyboard.press('Escape');
      await expect(field).toHaveCount(0);
      await expect(bubble.locator('.map-name')).toHaveText(RENAMED);
      await expect.poll(() => focusedCluster(page)).toBe(renamed.id);
      // The new name is laid out like the others.
      expectLaidOut(await geometry(page));
    });

    await test.step('Enter opens Explore limited to that cluster', async () => {
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(new RegExp(`#/explore\\?cluster=${encodeURIComponent(renamed.id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
      await expect(page.getByRole('group', { name: 'Cluster', exact: true })).toContainText(`Only ${RENAMED}`, { timeout: SETTLED_TIMEOUT });
      await expect(page.locator('.graph-status')).toContainText(`Showing ${renamed.size.toLocaleString('en')} of ${ARCHIVE_PRESETS.medium.toLocaleString('en')} subjects`, { timeout: SETTLED_TIMEOUT });
      // Every cluster again, from the bar.
      await page.getByRole('button', { name: 'Every cluster' }).click();
      await expect(page.locator('.graph-status')).toContainText(`${ARCHIVE_PRESETS.medium.toLocaleString('en')} subjects ·`);
      await expect(page.locator('.graph-progress')).toHaveCount(0, { timeout: SETTLED_TIMEOUT });
    });

    let after = 0;
    await test.step('new visits, then the rebuild they cause: the cluster keeps its id and the owner\'s name', async () => {
      const helper = await context?.newPage();
      if (!helper) throw new Error('no page for the helper');
      await helper.goto(`chrome-extension://${extensionId}/dashboard.html#/import`);
      await helper.evaluate(visitsCode);
      const counts = await helper.evaluate(() => (globalThis as unknown as Global).mapVisits.add(40, 3));
      expect(counts.added).toBe(43);
      await helper.close();

      await page.goto(`chrome-extension://${extensionId}/dashboard.html#/map`);
      await mapShown(page);
      after = (await statusCounts(page)).subjects;
      // The three new pages are three new subjects: the graph was built again, not read from the cache.
      expect(after).toBe(ARCHIVE_PRESETS.medium + 3);
      await expect(page.locator(`.map-svg a.map-bubble[data-cluster="${renamed.id}"]`)).toHaveAttribute('aria-label', new RegExp(`^${RENAMED}, `));
      expectLaidOut(await countsAddUp(page, after));
      await expect(page.locator('section.map')).toHaveAttribute('data-settled', 'true', { timeout: SETTLED_TIMEOUT });
    });

    await test.step('and after a rebuild from nothing, the cache forgotten', async () => {
      await page.evaluate(visitsCode);
      await page.evaluate(() => (globalThis as unknown as Global).mapVisits.dropCache());
      await page.reload();
      await mapShown(page);
      await expect(page.locator(`.map-svg a.map-bubble[data-cluster="${renamed.id}"]`)).toHaveAttribute('aria-label', new RegExp(`^${RENAMED}, `));
      expectLaidOut(await countsAddUp(page, after));
    });
  } finally {
    // Closed first: an open browser holds the profile's files.
    await context?.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('the Map on large: drawn without overlaps, the smaller groups listed, counted in full', async ({ bench }) => {
  test.setTimeout(420_000);
  const profile = mkdtempSync(join(tmpdir(), 'wikitrace-map-large-'));
  let context: BrowserContext | undefined;
  try {
    await test.step('store the large archive, then reopen the browser on it', async () => {
      await store(bench, profile, 'large');
    });
    context = await bench.launch(built, profile);
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 900 });
    // The dashboard opens on Import, which builds no graph, and the Map is opened from there: the
    // tasks watched are the Map's own, not the page's start.
    await page.goto(`chrome-extension://${await extensionIdOf(context)}/dashboard.html#/import`);
    await expect(page.getByRole('list', { name: 'Pages and visits per site' })).toBeVisible({ timeout: MAP_TIMEOUT });
    const opened = await page.evaluate(() => {
      const tasks: { start: number; duration: number }[] = [];
      (globalThis as unknown as { mapLongTasks: typeof tasks }).mapLongTasks = tasks;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) tasks.push({ start: entry.startTime, duration: entry.duration });
      }).observe({ type: 'longtask', buffered: false });
      return performance.now();
    });
    await page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name: 'Map', exact: true }).click();
    await mapShown(page);

    await test.step('the page\'s thread stays free while the Map is opened, its view received and drawn', async () => {
      const tasks = await page.evaluate(async () => {
        // Past the next frame, so that the observer has been told of the task that fitted the labels.
        await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
        return (globalThis as unknown as { mapLongTasks: { start: number; duration: number }[] }).mapLongTasks;
      });
      const since = tasks.filter((task) => task.start + task.duration >= opened);
      console.log(`long tasks: ${JSON.stringify(since.map((task) => [Math.round(task.start - opened), Math.round(task.duration)]))}`);
      expect(since.filter((task) => task.duration > LONGEST_TASK_MS).map((task) => Math.round(task.duration))).toEqual([]);
    });

    await test.step('bubbles and labels never meet, at the size the window gives and in a narrow one', async () => {
      expectLaidOut(await geometry(page));
      // Narrower: the map is drawn smaller, in proportion.
      await page.setViewportSize({ width: 800, height: 900 });
      expectLaidOut(await geometry(page));
      await page.setViewportSize({ width: 1280, height: 900 });
    });

    await test.step('the smaller groups open as a list with the keyboard, and the counts add up to every subject', async () => {
      const more = page.locator('.map-rest button');
      await expect(more).toHaveText(/^and [\d,]+ smaller groups?$/);
      const listed = Number((await more.textContent())?.replace(/\D/g, ''));
      await more.focus();
      await page.keyboard.press('Enter');
      await expect(more).toHaveAttribute('aria-expanded', 'true');
      await expect(page.getByRole('list', { name: 'Smaller groups' }).getByRole('listitem')).toHaveCount(listed);
      const drawn = await countsAddUp(page, ARCHIVE_PRESETS.large);
      expect(drawn.bubbles.length).toBe(60);
      expect(drawn.rest.length).toBe(listed);
      console.log(`large: ${String(drawn.bubbles.length)} bubbles, ${String(drawn.rest.length)} smaller groups listed`);
    });
  } finally {
    await context?.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
});
