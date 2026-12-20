// The Explore tab on the `medium` archive (PLAN.md task 5.1, BRIEF.md sections 11 and 12), in the
// built extension: the graph is drawn (its pixels are read back, in both themes), the camera
// zooms and fits, a lost WebGL context is restored with its picture, leaving the tab frees the
// renderer, and with WebGL disabled the view offers the Library.
//
// Pixels are read from screenshots of the graph's area: sigma's canvas keeps no drawing buffer
// between frames, so the picture on screen is the one to measure. Each screenshot is decoded in
// the page and reduced to the pixels that differ from the background, the pixels of each topic's
// colour, and a coarse grid of where the drawing is, which two pictures are compared by. Clusters'
// names are page text over the canvas, so they are hidden while measuring it.
//
// One test, in steps: every step needs the archive stored. As in graph-worker.spec.ts, the browser
// is closed after storing it and reopened on the same profile.

import type { BrowserContext, Page } from '@playwright/test';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TOPICS, UNSORTED, type PageTopic } from '../../src/core/topics';
import { PALETTES } from '../../src/ui/graph/palette';
import type { GraphFill } from './graph-fill';
import { built, expect, root, serviceWorkerOf, test } from './harness';

/** A first layout of `medium` took about 8 s on the owner's machine. */
const LAYOUT_TIMEOUT = 120_000;
const GRID = 16;
/** The share of the graph's area that must be drawn for the picture not to count as blank; the fitted `medium` graph covers about a fifth. */
const DRAWN_MIN = 0.02;
/** At most this share drawn while the context is lost: nothing, give or take the scaling of the screenshot. */
const BLANK_MAX = 0.001;
/** Topics whose colour must be found in the picture; `medium` has subjects of every topic. */
const TOPICS_SEEN_MIN = 8;
/** Pixels of a topic's exact colour for it to count as seen: a few subjects' worth. */
const TOPIC_PIXELS_MIN = 30;
/** Two pictures of the same view differ by less than this (see `difference`); a zoomed one by far more. */
const SAME_PICTURE = 0.06;
const OTHER_PICTURE = 0.3;

const TOPIC_IDS: PageTopic[] = [...TOPICS.map((topic) => topic.id), UNSORTED];

interface Global {
  graphFill: GraphFill;
}

interface Picture {
  /** The share of pixels that differ from the background. */
  drawn: number;
  /** Pixels of each colour asked for, in order. */
  colours: number[];
  /** The share of drawn pixels in each cell of a GRID × GRID grid, row by row. */
  grid: number[];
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

/** A screenshot of the graph's area, decoded in the page and measured against `background`. */
async function picture(page: Page, background: string, colours: readonly string[]): Promise<Picture> {
  const png = await page.locator('.graph-canvas').screenshot({ style: '.sigma-cluster-names { visibility: hidden !important; }' });
  return page.evaluate(
    async ({ base64, background, colours, grid }) => {
      const rgb = (hex: string): [number, number, number] => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d');
      if (!context) throw new Error('no 2D context to decode the screenshot');
      context.drawImage(bitmap, 0, 0);
      const { data, width, height } = context.getImageData(0, 0, bitmap.width, bitmap.height);
      const [br, bg, bb] = rgb(background);
      const targets = colours.map(rgb);
      const counts = targets.map(() => 0);
      const cells = new Array<number>(grid * grid).fill(0);
      let drawn = 0;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4;
          const r = data[i] ?? 0;
          const g = data[i + 1] ?? 0;
          const b = data[i + 2] ?? 0;
          if (Math.abs(r - br) + Math.abs(g - bg) + Math.abs(b - bb) <= 30) continue;
          drawn++;
          const cell = Math.floor((y * grid) / height) * grid + Math.floor((x * grid) / width);
          cells[cell] = (cells[cell] ?? 0) + 1;
          targets.forEach(([tr, tg, tb], k) => {
            if (Math.abs(r - tr) <= 6 && Math.abs(g - tg) <= 6 && Math.abs(b - tb) <= 6) counts[k] = (counts[k] ?? 0) + 1;
          });
        }
      }
      const cellArea = (width * height) / (grid * grid);
      return { drawn: drawn / (width * height), colours: counts, grid: cells.map((n) => n / cellArea) };
    },
    { base64: png.toString('base64'), background, colours, grid: GRID },
  );
}

/** How much two pictures differ: the drawing moved between the cells of the grid, relative to the drawing. 0 for the same picture. */
function difference(a: Picture, b: Picture): number {
  let moved = 0;
  let total = 0;
  a.grid.forEach((share, i) => {
    moved += Math.abs(share - (b.grid[i] ?? 0));
    total += Math.max(share, b.grid[i] ?? 0);
  });
  return total === 0 ? 0 : moved / total;
}

/** The picture once it has stopped changing: two screenshots in a row the same. */
async function steadyPicture(page: Page, background: string, colours: readonly string[]): Promise<Picture> {
  let last = await picture(page, background, colours);
  let steady: Picture | undefined;
  await expect
    .poll(
      async () => {
        const next = await picture(page, background, colours);
        const moved = difference(last, next);
        last = next;
        if (moved < 0.005) steady = next;
        return steady !== undefined;
      },
      { message: 'the picture stops changing', timeout: 30_000, intervals: [100] },
    )
    .toBe(true);
  return steady ?? last;
}

function topicColours(theme: 'light' | 'dark'): string[] {
  return TOPIC_IDS.map((id) => PALETTES[theme].topics[id]);
}

/** The topics whose colour covers at least TOPIC_PIXELS_MIN pixels. */
function topicsSeen(shot: Picture): PageTopic[] {
  return TOPIC_IDS.filter((_, k) => (shot.colours[k] ?? 0) >= TOPIC_PIXELS_MIN);
}

const zoomOf = (page: Page) => page.getByRole('status', { name: 'Zoom' });

async function zoomPercent(page: Page): Promise<number> {
  return Number((await zoomOf(page).textContent())?.replace('%', ''));
}

function graphWorkerOf(page: Page) {
  return page.workers().find((worker) => worker.url().endsWith('/graph-worker.js'));
}

test('Explore on the medium archive: drawn in both themes, zoom and fit, a lost context restored, freed on leaving, the Library without WebGL', async ({ bench }) => {
  test.setTimeout(300_000);
  const fillCode = await bundle('graph-fill.ts');
  const profile = mkdtempSync(join(tmpdir(), 'wikitrace-explore-'));
  let context: BrowserContext | undefined;
  try {
    await test.step('store the medium archive, then reopen the browser on it', async () => {
      const filling = await bench.launch(built, profile);
      const page = await filling.newPage();
      await page.goto(`chrome-extension://${await extensionIdOf(filling)}/dashboard.html`);
      await page.evaluate(fillCode);
      const filled = await page.evaluate(() => (globalThis as unknown as Global).graphFill.fill('medium'));
      console.log(`stored ${String(filled.pages)} pages and ${String(filled.visits)} visits in ${filled.took.toFixed(0)} ms`);
      await filling.close();
    });
    context = await bench.launch(built, profile);
    const extensionId = await extensionIdOf(context);
    await withWebGL(context, extensionId);
    await context.close();

    context = await bench.launch(built, profile, ['--disable-webgl']);
    await withoutWebGL(context, await extensionIdOf(context));
  } finally {
    // Closed first: an open browser holds the profile's files.
    await context?.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
});

async function withWebGL(context: BrowserContext, extensionId: string): Promise<void> {
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 860 });
  const light = PALETTES.light.background;
  let fitted: Picture | undefined;

  await test.step('the graph is drawn: its pixels show subjects in their topics\' colours, and clusters are named', async () => {
    const started = Date.now();
    await page.goto(`chrome-extension://${extensionId}/dashboard.html#/explore`);
    await expect(page.getByRole('status').filter({ hasText: '2,000 subjects ·' })).toBeVisible({ timeout: 60_000 });
    const drawnAt = Date.now() - started;
    await expect(page.locator('.graph-progress')).toHaveCount(0, { timeout: LAYOUT_TIMEOUT });
    console.log(`drawn ${String(drawnAt)} ms after opening the tab, laid out after ${String(Date.now() - started)} ms`);
    await expect(zoomOf(page)).toHaveText('100%');
    fitted = await steadyPicture(page, light, topicColours('light'));
    const seen = topicsSeen(fitted);
    console.log(`fitted, light: ${(fitted.drawn * 100).toFixed(1)} % of the area drawn, topics seen: ${seen.join(', ')}`);
    expect(fitted.drawn).toBeGreaterThan(DRAWN_MIN);
    expect(seen.length).toBeGreaterThanOrEqual(TOPICS_SEEN_MIN);
    const names = page.locator('.cluster-name:visible');
    expect(await names.count()).toBeGreaterThanOrEqual(3);
    // Page text, as the clusters' names are written.
    expect((await names.first().textContent())?.length).toBeGreaterThan(0);
  });

  await test.step('zoom in and out with the buttons and the wheel, then Fit shows the whole graph again', async () => {
    const zoomIn = page.getByRole('button', { name: 'Zoom in' });
    await zoomIn.click();
    await expect(zoomOf(page)).toHaveText('160%');
    await zoomIn.click();
    await expect(zoomOf(page)).toHaveText('256%');
    const zoomed = await steadyPicture(page, light, topicColours('light'));
    console.log(`zoomed in to 256 %: ${(zoomed.drawn * 100).toFixed(1)} % drawn, difference from the fitted picture ${difference(fitted ?? zoomed, zoomed).toFixed(3)}`);
    expect(difference(fitted ?? zoomed, zoomed)).toBeGreaterThan(OTHER_PICTURE);
    expect(zoomed.drawn).toBeGreaterThan(DRAWN_MIN);
    // Zoomed in, subjects' own labels take over from the clusters' names.
    await expect(page.locator('.cluster-name:visible')).toHaveCount(0);

    const box = await page.locator('.graph-canvas').boundingBox();
    if (!box) throw new Error('the graph has no box');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -200);
    await expect.poll(() => zoomPercent(page), { message: 'the wheel zooms in' }).toBeGreaterThan(256);
    await expect.poll(async () => { const a = await zoomPercent(page); await page.waitForTimeout(100); return a === (await zoomPercent(page)); }).toBe(true);
    const wheeled = await zoomPercent(page);
    await page.getByRole('button', { name: 'Zoom out' }).click();
    await expect.poll(() => zoomPercent(page), { message: 'Zoom out zooms out' }).toBeLessThan(wheeled);

    await page.getByRole('button', { name: 'Fit' }).click();
    await expect(zoomOf(page)).toHaveText('100%');
    const refitted = await steadyPicture(page, light, topicColours('light'));
    console.log(`fitted again: difference from the first fitted picture ${difference(fitted ?? refitted, refitted).toFixed(3)}`);
    expect(difference(fitted ?? refitted, refitted)).toBeLessThan(SAME_PICTURE);
    await expect.poll(() => page.locator('.cluster-name:visible').count()).toBeGreaterThanOrEqual(3);
  });

  await test.step('the dark theme draws the same graph in its own colours', async () => {
    await page.getByLabel('Theme').selectOption('dark');
    const dark = await steadyPicture(page, PALETTES.dark.background, topicColours('dark'));
    const seen = topicsSeen(dark);
    console.log(`fitted, dark: ${(dark.drawn * 100).toFixed(1)} % drawn, topics seen: ${seen.join(', ')}`);
    expect(dark.drawn).toBeGreaterThan(DRAWN_MIN);
    expect(seen.length).toBeGreaterThanOrEqual(TOPICS_SEEN_MIN);
    expect(difference(fitted ?? dark, dark)).toBeLessThan(SAME_PICTURE);
    // And back: the light theme's colours return.
    await page.getByLabel('Theme').selectOption('light');
    const back = await steadyPicture(page, light, topicColours('light'));
    expect(topicsSeen(back).length).toBeGreaterThanOrEqual(TOPICS_SEEN_MIN);
  });

  await test.step('losing the WebGL context blanks the picture and says so; restoring it brings the picture back', async () => {
    await page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>('.graph-canvas canvas.sigma-stage');
      const lose = canvas?.getContext('webgl2')?.getExtension('WEBGL_lose_context');
      if (!lose) throw new Error('no WebGL context to lose');
      (globalThis as unknown as { loseContext: WEBGL_lose_context }).loseContext = lose;
      lose.loseContext();
    });
    const notice = page.getByRole('alert').filter({ hasText: 'took the graphics away' });
    await expect(notice).toBeVisible();
    const blank = await steadyPicture(page, light, []);
    console.log(`context lost: ${(blank.drawn * 100).toFixed(3)} % drawn`);
    expect(blank.drawn).toBeLessThan(BLANK_MAX);

    await page.evaluate(() => {
      (globalThis as unknown as { loseContext: WEBGL_lose_context }).loseContext.restoreContext();
    });
    await expect(notice).toHaveCount(0);
    const restored = await steadyPicture(page, light, topicColours('light'));
    console.log(`context restored: ${(restored.drawn * 100).toFixed(1)} % drawn, difference from before ${difference(fitted ?? restored, restored).toFixed(3)}`);
    expect(restored.drawn).toBeGreaterThan(DRAWN_MIN);
    expect(topicsSeen(restored).length).toBeGreaterThanOrEqual(TOPICS_SEEN_MIN);
    expect(difference(fitted ?? restored, restored)).toBeLessThan(SAME_PICTURE);
  });

  await test.step('leaving the tab frees the renderer: its canvas leaves the page, its WebGL context is given back, its worker stops', async () => {
    await page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>('.graph-canvas canvas.sigma-stage');
      const gl = canvas?.getContext('webgl2');
      if (!canvas || !gl) throw new Error('no graph drawn');
      Object.assign(globalThis, { stage: canvas, stageGl: gl });
    });
    const worker = graphWorkerOf(page);
    if (!worker) throw new Error('no graph worker runs in the page');
    const closed = worker.waitForEvent('close', { timeout: 10_000 });
    await page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name: 'Library', exact: true }).click();
    await expect(page.locator('#view-title')).toHaveText('Library');
    const left = await page.evaluate(() => {
      const { stage, stageGl } = globalThis as unknown as { stage: HTMLCanvasElement; stageGl: WebGL2RenderingContext };
      return { attached: stage.isConnected, lost: stageGl.isContextLost(), canvases: document.querySelectorAll('canvas').length };
    });
    expect(left).toEqual({ attached: false, lost: true, canvases: 0 });
    await closed;

    // Coming back draws it again, from the worker's cache.
    await page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name: 'Explore', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '2,000 subjects ·' })).toBeVisible({ timeout: 60_000 });
    const again = await steadyPicture(page, light, topicColours('light'));
    expect(again.drawn).toBeGreaterThan(DRAWN_MIN);
    expect(difference(fitted ?? again, again)).toBeLessThan(SAME_PICTURE);
  });
  await page.close();
}

async function withoutWebGL(context: BrowserContext, extensionId: string): Promise<void> {
  await test.step('with WebGL disabled, the view says so and offers the Library, without starting the graph worker', async () => {
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/dashboard.html#/explore`);
    await expect(page.getByRole('heading', { name: 'The graph cannot be drawn here' })).toBeVisible();
    await expect(page.locator('main')).toContainText('WebGL');
    expect(await page.locator('canvas').count()).toBe(0);
    expect(graphWorkerOf(page)).toBeUndefined();
    await page.getByRole('link', { name: 'Open the Library' }).click();
    await expect(page).toHaveURL(/#\/library$/);
    await expect(page.locator('#view-title')).toHaveText('Library');
    await page.close();
  });
}
