// Explore's filters and search (PLAN.md task 5.3, BRIEF.md section 11), in the built extension.
//
// On a small invented archive (filters-fill.ts) whose nine subjects each have a topic of their
// own, the subjects drawn are told apart by colour, read from screenshots of the graph's area:
// each filter alone, and two together, draw exactly the subjects expected; a reload keeps them;
// a search for "entropia", typed without its accent or capital, flies to "Entropìa".
//
// On `large`, a click in the legend is drawn within 300 ms: from the click to the end of the
// rendering of the frame sigma draws it in, measured in the page: the median of five clicks. The
// picture of that frame is read from the canvases themselves, inside the frame, to show that it
// is the filtered one; and the graph's area keeps its size, since a page that moved around it
// would make sigma resize and redraw everything (it did, until the legend's lines stopped changing).

import type { BrowserContext, Page } from '@playwright/test';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TOPICS, UNSORTED, type PageTopic } from '../../src/core/topics';
import { PALETTES } from '../../src/ui/graph/palette';
import type { FiltersFill } from './filters-fill';
import { ENTROPIA, SUBJECTS } from './filters-fill';
import type { GraphFill } from './graph-fill';
import { built, expect, root, serviceWorkerOf, test } from './harness';

const LIGHT = PALETTES.light;
/** Pixels of a subject's colour for it to count as drawn: it is about a dozen pixels wide. */
const DRAWN_MIN = 20;
/** Half the side of the square at the middle of the canvas, where a subject flown to is drawn. */
const MIDDLE = 10;
const LEGEND_CLICK_MS = 300;
/**
 * Clicks in the legend measured on `large`, whose median is held to the budget. Over some fifteen
 * runs on the owner's machine, the first click after the layout took 150 to 330 ms (code run for
 * the first time, in the page and in sigma; once 996 ms, after the whole suite) and the others 25
 * to 100 ms, with a rare one of 500 ms when the machine was busy. As in graph-worker.spec.ts and record.spec.ts, one sample measures
 * the machine's load as much as the code.
 */
const CLICKS = 5;
/** A first layout of `large` takes about half a minute, with a slow machine's margin. */
const LAYOUT_TIMEOUT = 180_000;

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

interface Shot {
  middle: number[];
  whole: number[];
}

/** A screenshot of the graph's area, decoded in the page: pixels of each of `colours`, in the middle square and in all. */
async function shot(page: Page, colours: readonly string[]): Promise<Shot> {
  const png = await page.locator('.graph-canvas').screenshot({ style: '.sigma-cluster-names { visibility: hidden !important; }' });
  return page.evaluate(
    async ({ base64, colours, half }) => {
      const rgb = (hex: string): [number, number, number] => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d');
      if (!context) throw new Error('no 2D context to decode the screenshot');
      context.drawImage(bitmap, 0, 0);
      const { data, width, height } = context.getImageData(0, 0, bitmap.width, bitmap.height);
      const targets = colours.map(rgb);
      const middle = targets.map(() => 0);
      const whole = targets.map(() => 0);
      const cx = Math.floor(width / 2);
      const cy = Math.floor(height / 2);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4;
          const inMiddle = Math.abs(x - cx) <= half && Math.abs(y - cy) <= half;
          targets.forEach(([r, g, b], k) => {
            if (Math.abs((data[i] ?? 0) - r) <= 6 && Math.abs((data[i + 1] ?? 0) - g) <= 6 && Math.abs((data[i + 2] ?? 0) - b) <= 6) {
              whole[k] = (whole[k] ?? 0) + 1;
              if (inMiddle) middle[k] = (middle[k] ?? 0) + 1;
            }
          });
        }
      }
      return { middle, whole };
    },
    { base64: png.toString('base64'), colours, half: MIDDLE },
  );
}

const SUBJECT_COLOURS = SUBJECTS.map((subject) => LIGHT.topics[subject.topic]);

/** The titles of the subjects drawn, in the fixture's order; a subject neither clearly drawn nor absent is named with its pixels. */
async function drawnSubjects(page: Page): Promise<string[]> {
  const { whole } = await shot(page, SUBJECT_COLOURS);
  return SUBJECTS.flatMap((subject, i) => {
    const pixels = whole[i] ?? 0;
    if (pixels >= DRAWN_MIN) return [subject.title];
    return pixels === 0 ? [] : [`${subject.title}? (${String(pixels)} pixels)`];
  });
}

/** Waits until exactly the subjects titled `titles` are drawn. */
async function expectDrawn(page: Page, titles: readonly string[]): Promise<void> {
  await expect.poll(() => drawnSubjects(page), { timeout: 15_000 }).toEqual(SUBJECTS.map((s) => s.title).filter((title) => titles.includes(title)));
}

const statusOf = (page: Page) => page.getByRole('status').filter({ hasText: 'subjects ·' });

/** Waits until the graph is drawn, laid out and not being rebuilt. */
async function settled(page: Page, timeout = 60_000): Promise<void> {
  await expect(statusOf(page)).toBeVisible({ timeout });
  await expect(page.locator('.graph-progress')).toHaveCount(0, { timeout });
  await expect(page.locator('.graph-updating')).toHaveCount(0, { timeout });
}

const group = (page: Page, name: string) => page.getByRole('group', { name, exact: true });
const toggle = (page: Page, groupName: string, name: string) => group(page, groupName).locator('button.filter-toggle').filter({ has: page.locator('.filter-name', { hasText: new RegExp(`^${name}$`) }) });

const titles = (...ids: string[]): string[] => ids.map((id) => SUBJECTS.find((s) => s.id === id || s.key === id)?.title ?? id);
const ALL = SUBJECTS.map((s) => s.title);
const TRECCANI = SUBJECTS.filter((s) => s.site === 'treccani').map((s) => s.title);

test('Explore\'s filters: site, topic, edge type and period, alone and together, kept by a reload; a search that flies to "Entropìa"', async ({ context, extensionId }) => {
  test.setTimeout(240_000);
  const fillCode = await bundle('filters-fill.ts');
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 900 });
  const dashboard = `chrome-extension://${extensionId}/dashboard.html`;
  await page.goto(`${dashboard}#/import`);
  await page.evaluate(fillCode);
  const filled = await page.evaluate(() => (globalThis as unknown as { filtersFill: FiltersFill }).filtersFill.fill());
  expect(filled).toEqual({ pages: 9, visits: 108 });
  await page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name: 'Explore', exact: true }).click();
  await settled(page);
  await page.mouse.move(5, 5);
  await expect(statusOf(page)).toHaveText('9 subjects · 3 connections');

  await test.step('with no filter, every subject is drawn, each in its topic\'s colour', async () => {
    await expectDrawn(page, ALL);
    // The legend lists each topic with its subjects, and the connections with theirs.
    await expect(group(page, 'Topics').locator('button.filter-toggle')).toHaveCount(9);
    await expect(toggle(page, 'Topics', 'Science & mathematics').locator('.filter-count')).toHaveText('1');
    expect(await group(page, 'Connections').locator('.filter-count').allTextContents()).toEqual(['1', '1', '1', '0']);
    expect(await group(page, 'Sites').locator('.filter-name').allTextContents()).toEqual(['Wikipedia', 'Treccani', 'Il Post']);
  });

  await test.step('the site filter alone: Wikipedia and Il Post off leave the Treccani subjects', async () => {
    await toggle(page, 'Sites', 'Wikipedia').click();
    await toggle(page, 'Sites', 'Il Post').click();
    await expect(toggle(page, 'Sites', 'Wikipedia')).toHaveAttribute('aria-pressed', 'false');
    await expect(page).toHaveURL(/#\/explore\?site=treccani,custom$/);
    await expect(statusOf(page)).toHaveText('Showing 3 of 9 subjects · 0 of 3 connections');
    await expectDrawn(page, TRECCANI);
    // The legend counts within the sites let in.
    await expect(toggle(page, 'Topics', 'History & war').locator('.filter-count')).toHaveText('0');
    await toggle(page, 'Sites', 'Wikipedia').click();
    await toggle(page, 'Sites', 'Il Post').click();
    await expect(page).toHaveURL(/#\/explore$/);
    await expectDrawn(page, ALL);
  });

  await test.step('the topic filter alone: the legend is the filter', async () => {
    await toggle(page, 'Topics', 'History & war').click();
    await toggle(page, 'Topics', 'Places').click();
    await expect(toggle(page, 'Topics', 'Places')).toHaveAttribute('aria-pressed', 'false');
    await expect(page).toHaveURL(/#\/explore\?topic=arts,media,thought,society,economy,science,life,tech,sports,unsorted$/);
    // Of the three connections, only the tag on Entropìa's item has both its subjects left.
    await expect(statusOf(page)).toHaveText('Showing 7 of 9 subjects · 1 of 3 connections');
    await expectDrawn(page, ALL.filter((title) => !titles('Q91000002', 'Q91000003').includes(title)));
    await group(page, 'Topics').getByRole('button', { name: 'All topics' }).click();
    await expect(page).toHaveURL(/#\/explore$/);
    await expectDrawn(page, ALL);
  });

  await test.step('the edge type filter alone: Links off hides the link and keeps every subject', async () => {
    await toggle(page, 'Connections', 'Links').click();
    await expect(page).toHaveURL(/#\/explore\?edge=trail,about,shared$/);
    await expect(statusOf(page)).toHaveText('Showing 9 of 9 subjects · 2 of 3 connections');
    await expectDrawn(page, ALL);
    await toggle(page, 'Connections', 'Links').click();
    await expect(statusOf(page)).toHaveText('9 subjects · 3 connections');
  });

  await test.step('the period alone rebuilds the graph: February leaves the three subjects read then', async () => {
    await group(page, 'Period').getByLabel('From').fill('2026-02-01');
    await group(page, 'Period').getByLabel('To').fill('2026-02-28');
    await expect(page).toHaveURL(/#\/explore\?from=2026-02-01&to=2026-02-28$/);
    // "Guerra dei trent'anni" was read in January, so Venezia's link to it is not in this graph.
    await expect(statusOf(page)).toHaveText('3 subjects · 0 connections', { timeout: 30_000 });
    await settled(page);
    await expectDrawn(page, titles('Q91000003', 'Q91000004', 'treccani:enciclopedia/borsa-valori'));
  });

  await test.step('two together: February and Wikipedia off leave the Treccani subjects read in February', async () => {
    await toggle(page, 'Sites', 'Wikipedia').click();
    await expect(page).toHaveURL(/#\/explore\?site=treccani,ilpost,custom&from=2026-02-01&to=2026-02-28$/);
    await expect(statusOf(page)).toHaveText('Showing 2 of 3 subjects · 0 of 0 connections');
    await expectDrawn(page, titles('Q91000004', 'treccani:enciclopedia/borsa-valori'));
  });

  await test.step('a reload keeps them', async () => {
    await page.reload();
    await settled(page);
    await page.mouse.move(5, 5);
    await expect(page).toHaveURL(/#\/explore\?site=treccani,ilpost,custom&from=2026-02-01&to=2026-02-28$/);
    await expect(statusOf(page)).toHaveText('Showing 2 of 3 subjects · 0 of 0 connections');
    await expect(toggle(page, 'Sites', 'Wikipedia')).toHaveAttribute('aria-pressed', 'false');
    await expect(group(page, 'Period').getByLabel('From')).toHaveValue('2026-02-01');
    await expect(group(page, 'Period').getByLabel('To')).toHaveValue('2026-02-28');
    await expectDrawn(page, titles('Q91000004', 'treccani:enciclopedia/borsa-valori'));
  });

  await test.step('two together without a period: Wikipedia only, and Philosophy & religion off', async () => {
    await group(page, 'Period').getByRole('button', { name: 'Any time' }).click();
    // Wikipedia is still off: the Treccani and Il Post subjects of every month, and the tag between two of them.
    await expect(statusOf(page)).toHaveText('Showing 6 of 9 subjects · 1 of 3 connections', { timeout: 30_000 });
    await settled(page);
    await toggle(page, 'Sites', 'Wikipedia').click();
    await toggle(page, 'Sites', 'Treccani').click();
    await toggle(page, 'Sites', 'Il Post').click();
    await toggle(page, 'Topics', 'Philosophy & religion').click();
    await expect(page).toHaveURL(/#\/explore\?site=wikipedia,custom&topic=arts,media,history,society,economy,science,life,tech,places,sports,unsorted$/);
    await expect(statusOf(page)).toHaveText('Showing 2 of 9 subjects · 1 of 3 connections');
    await expectDrawn(page, titles('Q91000002', 'Q91000003'));
    await page.reload();
    await settled(page);
    await page.mouse.move(5, 5);
    await expect(statusOf(page)).toHaveText('Showing 2 of 9 subjects · 1 of 3 connections');
    await expectDrawn(page, titles('Q91000002', 'Q91000003'));
    await page.goto(`${dashboard}#/explore`);
    await page.reload();
    await settled(page);
    await page.mouse.move(5, 5);
    await expectDrawn(page, ALL);
  });

  await test.step('a search for "entropia", without its accent or capital, finds "Entropìa" and flies to it', async () => {
    const search = page.getByRole('searchbox', { name: 'Find a subject' });
    await search.fill('entropia');
    const found = page.getByRole('list', { name: 'Subjects found' }).getByRole('button');
    await expect(found).toHaveText(['Entropìa']);
    await search.press('Enter');
    await expect(page.getByRole('list', { name: 'Subjects found' })).toHaveCount(0);
    await expect(page.locator('aside.graph-panel').getByRole('heading', { level: 2 })).toHaveText('Entropìa');
    await expect(page).toHaveURL(new RegExp(`#/explore\\?subject=${ENTROPIA}$`));
    // Flown to: the camera stops with Entropìa in the middle of the canvas.
    const science = LIGHT.topics.science;
    await expect.poll(async () => (await shot(page, [science])).middle[0] ?? 0, { timeout: 10_000 }).toBeGreaterThanOrEqual(DRAWN_MIN);
    // A name that no subject has says so.
    await search.fill('zzz');
    await expect(page.getByText('No subject is called that.')).toBeVisible();
  });
});

interface Global {
  graphFill: GraphFill;
}

interface ClickSample {
  /** From the click to the end of sigma's drawing of the next frame, in ms. */
  drawn: number;
  /** From the click to the end of that frame's rendering steps (style, layout, paint): the picture is on screen. */
  shown: number;
  /** Pixels of the topic clicked, and of another topic, in the canvases read inside the frame drawn. */
  clicked: number;
  other: number;
  /** The graph's area, before and after: a click that moves the page around it makes sigma resize and redraw everything. */
  size: [string, string];
}

/**
 * Clicks the legend's button named `name` and measures, in the page, when the click is drawn. The
 * renderer asks for a frame while the view renders the click, in a microtask; a frame asked for
 * after that microtask comes after sigma's drawing in the same frame. Inside it, the canvases
 * still hold what sigma drew, and when `read`, their pixels of `clicked` and `other` are counted
 * (-1 otherwise). Reading them back takes longer than the drawing, so a timed click reads nothing.
 */
function clickLegend(page: Page, name: string, clicked: string, other: string, read: boolean): Promise<ClickSample> {
  return page.evaluate(
    async ({ name, clicked, other, read }) => {
      const rgb = (hex: string): [number, number, number] => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
      const button = [...document.querySelectorAll<HTMLButtonElement>('[aria-label="Topics"] button.filter-toggle')].find((b) => b.querySelector('.filter-name')?.textContent === name);
      if (!button) throw new Error(`no legend button ${name}`);
      const container = document.querySelector<HTMLElement>('.graph-canvas');
      if (!container) throw new Error('no graph canvas');
      const frame = (): Promise<number> => new Promise((resolve) => requestAnimationFrame(() => { resolve(performance.now()); }));
      const count = (): { clicked: number; other: number } => {
        const width = container.clientWidth * devicePixelRatio;
        const height = container.clientHeight * devicePixelRatio;
        const picture = new OffscreenCanvas(width, height);
        const context = picture.getContext('2d');
        if (!context) throw new Error('no 2D context');
        for (const canvas of container.querySelectorAll('canvas')) context.drawImage(canvas, 0, 0, width, height);
        const { data } = context.getImageData(0, 0, width, height);
        const targets = [rgb(clicked), rgb(other)];
        const counts = [0, 0];
        for (let i = 0; i < data.length; i += 4) {
          targets.forEach(([r, g, b], k) => {
            if ((data[i + 3] ?? 0) === 255 && Math.abs((data[i] ?? 0) - r) <= 6 && Math.abs((data[i + 1] ?? 0) - g) <= 6 && Math.abs((data[i + 2] ?? 0) - b) <= 6) counts[k] = (counts[k] ?? 0) + 1;
          });
        }
        return { clicked: counts[0] ?? 0, other: counts[1] ?? 0 };
      };
      // Clicked once the page is idle, as a person clicks a graph that has settled: not while the
      // layout's last work (its buffers collected, the cache written) still holds the thread.
      await new Promise<void>((resolve) => {
        const wait = (): void => {
          requestIdleCallback((deadline) => {
            if (deadline.timeRemaining() >= 40) resolve();
            else wait();
          });
        };
        wait();
      });
      await frame();
      const sizeOf = (): string => `${String(container.clientWidth)}×${String(container.clientHeight)}`;
      const before = sizeOf();
      const started = performance.now();
      button.click();
      await Promise.resolve();
      const sample = await new Promise<{ drawn: number; shown: Promise<number>; clicked: number; other: number }>((resolve) => {
        requestAnimationFrame(() => {
          const drawn = performance.now() - started;
          // A task posted from the frame runs once its rendering steps are done: its picture is on screen.
          const channel = new MessageChannel();
          const shown = new Promise<number>((done) => {
            channel.port1.onmessage = () => {
              channel.port1.close();
              done(performance.now() - started);
            };
          });
          channel.port2.postMessage(null);
          // Reading the canvases back takes longer than drawing them: only when asked.
          resolve({ drawn, shown, ...(read ? count() : { clicked: -1, other: -1 }) });
        });
      });
      return { ...sample, shown: await sample.shown, size: [before, sizeOf()] as [string, string] };
    },
    { name, clicked, other, read },
  );
}

test('on the large archive, a click in the legend is drawn within 300 ms', async ({ bench }) => {
  test.setTimeout(420_000);
  const fillCode = await bundle('graph-fill.ts');
  const profile = mkdtempSync(join(tmpdir(), 'wikitrace-filters-'));
  let context: BrowserContext | undefined;
  try {
    await test.step('store the large archive, then reopen the browser on it', async () => {
      const filling = await bench.launch(built, profile);
      const page = await filling.newPage();
      await page.goto(`chrome-extension://${await extensionIdOf(filling)}/dashboard.html`);
      await page.evaluate(fillCode);
      const filled = await page.evaluate(() => (globalThis as unknown as Global).graphFill.fill('large'));
      console.log(`stored ${String(filled.pages)} pages and ${String(filled.visits)} visits in ${filled.took.toFixed(0)} ms`);
      await filling.close();
    });
    context = await bench.launch(built, profile);
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`chrome-extension://${await extensionIdOf(context)}/dashboard.html#/explore`);
    await settled(page, LAYOUT_TIMEOUT);
    await page.mouse.move(5, 5);

    const names = await group(page, 'Topics').locator('.filter-name').allTextContents();
    const [first, second] = names.map((name): { name: string; id: PageTopic } => ({ name, id: TOPICS.find((topic) => topic.name === name)?.id ?? UNSORTED }));
    if (!first || !second) throw new Error(`the legend has too few topics: ${names.join(', ')}`);
    const clickedColour = LIGHT.topics[first.id];
    const otherColour = LIGHT.topics[second.id];
    const button = toggle(page, 'Topics', first.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));

    await test.step(`a click in the legend is on screen within ${String(LEGEND_CLICK_MS)} ms: the median of ${String(CLICKS)} clicks`, async () => {
      const samples: ClickSample[] = [];
      for (let i = 0; i < CLICKS; i++) {
        const sample = await clickLegend(page, first.name, clickedColour, otherColour, false);
        samples.push(sample);
        await expect(button).toHaveAttribute('aria-pressed', i % 2 === 0 ? 'false' : 'true');
        expect(sample.size[1], `click ${String(i + 1)} leaves the graph's area as it was`).toBe(sample.size[0]);
      }
      console.log(`legend clicks: drawn after ${samples.map((s) => s.drawn.toFixed(1)).join(', ')} ms; on screen after ${samples.map((s) => s.shown.toFixed(1)).join(', ')} ms`);
      const sorted = samples.map((s) => s.shown).sort((a, b) => a - b);
      expect(sorted[Math.floor(sorted.length / 2)], 'the median click').toBeLessThanOrEqual(LEGEND_CLICK_MS);
    });

    await test.step('the frame drawn after a click in the legend is the filtered one: the topic clicked off is gone from it, and back after a second click', async () => {
      // An odd number of timed clicks leaves the first topic off: two more, read back, turn it on and off.
      for (const hiding of CLICKS % 2 === 1 ? [false, true] : [true, false]) {
        const sample = await clickLegend(page, first.name, clickedColour, otherColour, true);
        await expect(button).toHaveAttribute('aria-pressed', hiding ? 'false' : 'true');
        // The canvases read hold a picture: the other topic is in it.
        expect(sample.other, 'the other topic is drawn').toBeGreaterThan(0);
        if (hiding) expect(sample.clicked, 'the topic clicked off is gone from that frame').toBe(0);
        else expect(sample.clicked, 'the topic clicked on is back in that frame').toBeGreaterThan(0);
      }
    });
  } finally {
    // Closed first: an open browser holds the profile's files.
    await context?.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
});
