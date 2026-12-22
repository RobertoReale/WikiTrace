// Explore's "Save as PNG" (BRIEF.md section 11, PLAN.md task 6.5), in the built extension, on a
// synthetic archive of 150 subjects: the picture downloaded is the graph, not a blank image. It is
// decoded in the page and measured as explore.spec.ts measures screenshots: the share of pixels
// that differ from the theme's background, and how many topics' colours are in it.

import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TOPICS, UNSORTED } from '../../src/core/topics';
import { PALETTES } from '../../src/ui/graph/palette';
import type { GraphFill } from './graph-fill';
import { expect, root, test } from './harness';

const SUBJECTS = 150;
/** Explore says how many subjects it drew once the graph is on screen. */
const DRAWN_TIMEOUT = 60_000;
/** The share of the picture the graph must cover not to count as blank: about 7 % on the owner's machine; the clusters' names alone, over a blank canvas, 1.4 %. */
const DRAWN_MIN = 0.02;
/** Topics whose colour must be in the picture: the archive has subjects of every topic. */
const TOPICS_SEEN_MIN = 4;
const TOPIC_PIXELS_MIN = 20;

interface Global {
  graphFill: GraphFill;
}

async function fillBundle(): Promise<string> {
  const result = await build({
    entryPoints: [join(root, 'tests', 'e2e', 'graph-fill.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    target: 'chrome120',
    logLevel: 'warning',
  });
  const code = result.outputFiles[0]?.text;
  if (code === undefined) throw new Error('esbuild wrote no bundle of graph-fill.ts');
  return code;
}

test('Explore saves the graph as a PNG that is not blank', async ({ context, extensionId }) => {
  test.setTimeout(120_000);
  const page = await context.newPage();
  await page.setViewportSize({ width: 1100, height: 760 });
  await page.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await page.evaluate(await fillBundle());
  await page.evaluate((subjects) => (globalThis as unknown as Global).graphFill.fill(subjects), SUBJECTS);

  await page.goto(`chrome-extension://${extensionId}/dashboard.html#/explore`);
  const save = page.getByRole('button', { name: 'Save as PNG' });
  await expect(save).toBeVisible({ timeout: DRAWN_TIMEOUT });
  const downloading = page.waitForEvent('download');
  await save.click();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(/^wikitrace-graph-\d{4}-\d{2}-\d{2}\.png$/);
  const png = readFileSync(await download.path());
  expect([...png.subarray(1, 4)].map((byte) => String.fromCharCode(byte)).join('')).toBe('PNG');

  const palette = PALETTES.light;
  const colours = [...TOPICS.map((topic) => palette.topics[topic.id]), palette.topics[UNSORTED]];
  const measured = await page.evaluate(
    async ({ base64, background, colours }) => {
      const rgb = (hex: string): [number, number, number] => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d');
      if (!context) throw new Error('no 2D context to decode the picture');
      context.drawImage(bitmap, 0, 0);
      const { data, width, height } = context.getImageData(0, 0, bitmap.width, bitmap.height);
      const [br, bg, bb] = rgb(background);
      const targets = colours.map(rgb);
      const counts = targets.map(() => 0);
      let drawn = 0;
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i] ?? 0;
        const g = data[i + 1] ?? 0;
        const b = data[i + 2] ?? 0;
        if (Math.abs(r - br) + Math.abs(g - bg) + Math.abs(b - bb) <= 30) continue;
        drawn++;
        targets.forEach(([tr, tg, tb], k) => {
          if (Math.abs(r - tr) <= 6 && Math.abs(g - tg) <= 6 && Math.abs(b - tb) <= 6) counts[k] = (counts[k] ?? 0) + 1;
        });
      }
      return { width, height, drawn: drawn / (width * height), colours: counts };
    },
    { base64: png.toString('base64'), background: palette.background, colours },
  );
  console.log(`PNG ${String(measured.width)}×${String(measured.height)}: ${(measured.drawn * 100).toFixed(1)} % drawn, topic pixels ${String(measured.colours)}`);
  expect(measured.width).toBeGreaterThan(300);
  expect(measured.drawn).toBeGreaterThan(DRAWN_MIN);
  expect(measured.colours.filter((n) => n >= TOPIC_PIXELS_MIN).length).toBeGreaterThanOrEqual(TOPICS_SEEN_MIN);
});
