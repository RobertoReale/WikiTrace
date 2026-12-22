// Asking why in Explore (PLAN.md task 5.2, BRIEF.md section 11), in the built extension, on a
// small invented archive (panel-fill.ts): the panel of the subject "Velatura" lists its three
// pages with links that open them, its visits with dates, and one connection of each type with its
// reason in a sentence; a connection moves to the subject at its other end; a title holding
// `<img onerror>` is written as text; Escape closes the panel; hovering a subject fades the rest
// and clicking it opens its panel; overriding its topic changes its colour at once and survives a
// rebuild from nothing; dragging it pins it, and the pin is saved.
//
// Colours are read from screenshots of the graph's area, as in explore.spec.ts: the subject
// chosen through the address is moved to the middle of the canvas, so its colour is the colour
// of the pixels there.

import type { Page } from '@playwright/test';
import { build } from 'esbuild';
import { join } from 'node:path';
import { PALETTES } from '../../src/ui/graph/palette';
import { expect, root, test } from './harness';
import type { PanelFill } from './panel-fill';

const SUBJECT = 'Q90000001';
const XSS_TITLE = 'Prova <img src=x onerror="document.title=\'pwned\'">';
const LIGHT = PALETTES.light;
/** Half the side of the square at the middle of the canvas whose pixels are counted. */
const MIDDLE = 10;
/** Pixels of a colour in that square for the subject to count as drawn in it: the subject is about 8 pixels wide. */
const SUBJECT_PIXELS_MIN = 20;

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

interface Shot {
  /** Pixels of each colour asked for, in the square at the middle. */
  middle: number[];
  /** Pixels of each colour asked for, in the whole picture. */
  whole: number[];
}

/** A screenshot of the graph's area, decoded in the page: pixels of each of `colours`, in the middle and in all. */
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

const panel = (page: Page) => page.locator('aside.graph-panel');
const statusOf = (page: Page) => page.getByRole('status').filter({ hasText: 'subjects ·' });

/** Waits until the graph is drawn, laid out and not being rebuilt. */
async function settled(page: Page): Promise<void> {
  await expect(statusOf(page)).toContainText('45 subjects ·', { timeout: 60_000 });
  await expect(page.locator('.graph-progress')).toHaveCount(0, { timeout: 60_000 });
  await expect(page.locator('.graph-updating')).toHaveCount(0, { timeout: 60_000 });
}

/** Chooses `subject` through the address, which moves it to the middle of the canvas, and waits for the camera to stop. */
async function goTo(page: Page, subject: string): Promise<void> {
  await page.evaluate((hash) => { location.hash = hash; }, `#/explore?subject=${encodeURIComponent(subject)}`);
  await expect(panel(page)).toBeVisible();
  await steadyZoom(page);
}

async function steadyZoom(page: Page): Promise<void> {
  const zoom = page.getByRole('status', { name: 'Zoom' });
  await expect
    .poll(async () => {
      const before = await zoom.textContent();
      // A camera move lasts 400 ms.
      await page.waitForTimeout(150);
      return before === (await zoom.textContent());
    })
    .toBe(true);
  await page.waitForTimeout(500);
}

/** Moves the mouse off the graph, so that nothing is hovered. */
async function mouseAway(page: Page): Promise<void> {
  await page.mouse.move(5, 5);
}

/** Reads a record of the archive from the page. */
function archiveRecord(page: Page, store: string, key: string): Promise<unknown> {
  return page.evaluate(
    ({ store, key }) =>
      new Promise<unknown>((resolve, reject) => {
        const open = indexedDB.open('wikitrace');
        open.onerror = () => { reject(open.error ?? new Error('open failed')); };
        open.onsuccess = () => {
          const db = open.result;
          const request = db.transaction(store).objectStore(store).get(key);
          request.onsuccess = () => {
            db.close();
            resolve(request.result);
          };
          request.onerror = () => {
            db.close();
            reject(request.error ?? new Error('get failed'));
          };
        };
      }),
    { store, key },
  );
}

test('Explore asks why: a subject\'s panel, its connections and their reasons, a title written as text, Escape, hover and click, a topic override that lasts, a pin that is saved', async ({ context, extensionId }) => {
  test.setTimeout(240_000);
  const fillCode = await bundle('panel-fill.ts');
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 860 });
  page.on('dialog', (dialog) => { throw new Error(`a dialog opened: ${dialog.message()}`); });
  const dashboard = `chrome-extension://${extensionId}/dashboard.html`;
  await page.goto(`${dashboard}#/import`);
  await page.evaluate(fillCode);
  const filled = await page.evaluate(() => (globalThis as unknown as { panelFill: PanelFill }).panelFill.fill());
  expect(filled).toEqual({ pages: 47, visits: 49 });
  await page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name: 'Explore', exact: true }).click();
  await settled(page);

  await test.step('the panel of the invented subject shows its three pages, its visits with dates and one connection of each type with its reason', async () => {
    await goTo(page, SUBJECT);
    await expect(page).toHaveURL(new RegExp(`#/explore\\?subject=${SUBJECT}$`));
    await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText('Velatura');

    const pages = panel(page).locator('.panel-pages li');
    await expect(pages).toHaveCount(3);
    const links = panel(page).locator('.panel-pages a');
    expect(await links.evaluateAll((anchors) => anchors.map((a) => [a.textContent, a.getAttribute('href'), a.getAttribute('target'), a.getAttribute('rel')]))).toEqual([
      // The most visited first, then in key order.
      ['Velatura', 'https://it.wikipedia.org/wiki/Velatura', '_blank', 'noopener noreferrer'],
      ['velatura', 'https://www.treccani.it/enciclopedia/velatura/', '_blank', 'noopener noreferrer'],
      ['Sail plan', 'https://en.wikipedia.org/wiki/Sail_plan', '_blank', 'noopener noreferrer'],
    ]);
    await expect(panel(page)).toContainText('5 visits');
    await expect(panel(page).locator('.panel-visits time')).toHaveCount(5);
    // Dates, the newest first: 2 Mar 2026, 15:00 is the Treccani entry's visit.
    expect(await panel(page).locator('.panel-visits time').first().getAttribute('datetime')).toBe(new Date(Date.UTC(2026, 2, 2, 15, 0)).toISOString());

    const groups = panel(page).locator('.panel-group');
    expect(await groups.evaluateAll((sections) => sections.map((s) => s.getAttribute('aria-label')))).toEqual(['Trails', 'Links', 'Tags', 'Shared tags']);
    const reasons = await groups.evaluateAll((sections) => sections.map((s) => [...s.querySelectorAll('button.panel-connection')].map((b) => b.textContent)));
    expect(reasons).toEqual([
      [`You opened it from ${XSS_TITLE} once`],
      ['Vela links to it'],
      ['La regata d\'inverno is tagged with it'],
      ['Shares the tag nautica d\'altura with Il cantiere navale'],
    ]);
    await expect(panel(page).locator('.panel-topic-name')).toHaveText('Science & mathematics');
  });

  await test.step('a title holding <img onerror> is written as text, in the reason and in its own panel, where a connection leads', async () => {
    expect(await page.locator('.graph-panel img').count()).toBe(0);
    const trail = panel(page).getByRole('button', { name: 'You opened it from Prova' });
    expect(await trail.locator('em').textContent()).toBe(XSS_TITLE);
    await trail.click();
    await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText(XSS_TITLE);
    await expect(page).toHaveURL(/#\/explore\?subject=Q90000002$/);
    expect(await page.locator('.graph-panel img, main img').count()).toBe(0);
    await expect(panel(page).getByRole('button', { name: 'You opened Velatura from it once' })).toBeVisible();
    await expect(page).not.toHaveTitle('pwned');
    // And back, by the connection seen from the other end.
    await panel(page).getByRole('button', { name: 'You opened Velatura from it once' }).click();
    await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText('Velatura');
    await steadyZoom(page);
  });

  const science = LIGHT.topics.science;
  const history = LIGHT.topics.history;

  await test.step('Escape closes the panel; hovering the subject fades the rest, and clicking it opens its panel again', async () => {
    await page.keyboard.press('Escape');
    await expect(panel(page)).toHaveCount(0);
    await expect(page).toHaveURL(/#\/explore$/);
    await mouseAway(page);
    await steadyZoom(page);
    const colours = [science, LIGHT.topics.unsorted, LIGHT.fadedNode];
    const before = await shot(page, colours);
    expect(before.middle[0]).toBeGreaterThanOrEqual(SUBJECT_PIXELS_MIN);

    const box = await page.locator('.graph-canvas').boundingBox();
    if (!box) throw new Error('the graph has no box');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await expect
      .poll(async () => {
        const hovered = await shot(page, colours);
        return (hovered.whole[2] ?? 0) > (before.whole[2] ?? 0) && (hovered.whole[1] ?? 0) < (before.whole[1] ?? 0);
      }, { message: 'the subjects outside the hovered one\'s neighbourhood fade' })
      .toBe(true);
    const hovered = await shot(page, colours);
    console.log(`unsorted pixels ${String(before.whole[1])} → ${String(hovered.whole[1])} on hover; faded ${String(before.whole[2])} → ${String(hovered.whole[2])}`);

    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText('Velatura');
    await expect(page).toHaveURL(new RegExp(`#/explore\\?subject=${SUBJECT}$`));
    await mouseAway(page);
  });

  await test.step('overriding the topic changes the subject\'s colour at once, and the colour survives the rebuild', async () => {
    await goTo(page, SUBJECT);
    await mouseAway(page);
    const colours = [science, history];
    const before = await shot(page, colours);
    expect(before.middle[0]).toBeGreaterThanOrEqual(SUBJECT_PIXELS_MIN);
    expect(before.middle[1]).toBe(0);

    await panel(page).getByLabel('Topic of this subject').selectOption('history');
    await expect
      .poll(async () => (await shot(page, colours)).middle[1] ?? 0, { message: 'the subject turns to the colour of History & war' })
      .toBeGreaterThanOrEqual(SUBJECT_PIXELS_MIN);
    // Written on each of its pages, with when, which a merge settles by (src/core/merge.ts).
    for (const key of ['wiki:it:Velatura', 'wiki:en:Sail_plan', 'treccani:enciclopedia/velatura']) {
      expect(await archiveRecord(page, 'overrides', key)).toEqual({ key, topic: 'history', at: expect.any(Number) });
    }
    await settled(page);
    await expect(panel(page).locator('.panel-topic-name')).toHaveText('History & war');
    await expect(panel(page).getByLabel('Topic of this subject')).toHaveValue('history');
    await page.keyboard.press('Escape');
    await goTo(page, SUBJECT);
    await mouseAway(page);
    const rebuilt = await shot(page, colours);
    expect(rebuilt.middle[1]).toBeGreaterThanOrEqual(SUBJECT_PIXELS_MIN);
    expect(rebuilt.middle[0]).toBe(0);
    console.log(`science/history pixels in the middle: before ${String(before.middle)}, rebuilt ${String(rebuilt.middle)}`);
  });

  await test.step('dragging the subject, after the rebuild, pins it where it is dropped, and the pin is saved', async () => {
    const box = await page.locator('.graph-canvas').boundingBox();
    if (!box) throw new Error('the graph has no box');
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let step = 1; step <= 10; step++) await page.mouse.move(x + step * 8, y + step * 4);
    await page.mouse.up();
    await expect(panel(page)).toContainText('Pinned');
    await expect.poll(() => archiveRecord(page, 'meta', 'graphPins')).toMatchObject({ value: { [SUBJECT]: [expect.any(Number), expect.any(Number)] } });
    await mouseAway(page);
    // The subject went with the mouse: it is no longer in the middle, and is where the mouse let it go.
    const moved = await shot(page, [LIGHT.topics.history]);
    expect(moved.middle[0]).toBeLessThan(SUBJECT_PIXELS_MIN);
    // Dropping it was no click: its panel is still the one open.
    await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText('Velatura');
  });

  await test.step('rebuilt from nothing, the subject keeps the owner\'s topic and its pin, which Unpin takes away', async () => {
    const colours = [science, history];
    // The cached graph is thrown away and the page reloaded on the subject.
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const open = indexedDB.open('wikitrace');
          open.onerror = () => { reject(open.error ?? new Error('open failed')); };
          open.onsuccess = () => {
            const db = open.result;
            const tx = db.transaction('derived', 'readwrite');
            tx.objectStore('derived').delete('graph');
            tx.oncomplete = () => {
              db.close();
              resolve();
            };
            tx.onerror = () => { reject(tx.error ?? new Error('delete failed')); };
          };
        }),
    );
    expect(await archiveRecord(page, 'derived', 'graph')).toBeUndefined();
    await expect(page).toHaveURL(new RegExp(`#/explore\\?subject=${SUBJECT}$`));
    await page.reload();
    await settled(page);
    // Built, not opened from the cache: there was none, and the build has saved one.
    await expect.poll(async () => (await archiveRecord(page, 'derived', 'graph')) !== undefined, { timeout: 30_000 }).toBe(true);
    await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText('Velatura');
    await steadyZoom(page);
    await mouseAway(page);
    const reopened = await shot(page, colours);
    console.log(`science/history pixels in the middle, rebuilt from nothing: ${String(reopened.middle)}`);
    expect(reopened.middle[1]).toBeGreaterThanOrEqual(SUBJECT_PIXELS_MIN);
    expect(reopened.middle[0]).toBe(0);
    await expect(panel(page).locator('.panel-topic-name')).toHaveText('History & war');

    await expect(panel(page)).toContainText('Pinned');
    await panel(page).getByRole('button', { name: 'Unpin' }).click();
    await expect(panel(page)).not.toContainText('Pinned');
    await expect.poll(async () => ((await archiveRecord(page, 'meta', 'graphPins')) as { value: Record<string, unknown> } | undefined)?.value).toEqual({});
  });

  await page.close();
});
