// Focus (PLAN.md task 5.5, BRIEF.md section 11), in the built extension, on a small invented
// archive whose surroundings are known (focus-fill.ts): opened from a subject's panel in Explore,
// it shows exactly the subjects one step away, and two steps away when asked, never three; Back
// returns through three subjects, by the subjects' list, the panel's connections and the view's
// Back; and around a subject with 160 neighbours, the limit of 150 subjects keeps the 149 heaviest
// and says that 11 are hidden.
//
// The subjects shown are read from the list of them under the picture, made from the same
// answer of the worker as the picture; the picture itself is checked to be drawn.

import type { Page } from '@playwright/test';
import { build } from 'esbuild';
import { join } from 'node:path';
import { FARO, HEAVY, LIGHT, ONE_STEP, PORTO, THREE_STEPS, TWO_STEPS, APART, type FocusFill } from './focus-fill';
import { expect, root, test } from './harness';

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

const focusView = (page: Page) => page.getByRole('region', { name: 'Focus' });
const statusOf = (page: Page) => focusView(page).getByRole('status').filter({ hasText: 'one step away' });
const panel = (page: Page) => page.locator('aside.graph-panel');

/** The ids of the subjects listed at `steps` away, in the order listed. */
function listed(page: Page, steps: 1 | 2): Promise<string[]> {
  return focusView(page)
    .locator(`.focus-ring[data-steps="${String(steps)}"] button[data-subject]`)
    .evaluateAll((buttons) => buttons.map((b) => b.getAttribute('data-subject') ?? ''));
}

/** Waits until Focus shows `title` in its centre, with its panel. */
async function centredOn(page: Page, title: string): Promise<void> {
  await expect(focusView(page).locator('.focus-centre')).toHaveText(title);
  await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText(title);
}

/** Moves to `title` by the list of subjects shown. */
async function moveByList(page: Page, id: string): Promise<void> {
  const list = focusView(page).locator('details.focus-list');
  if ((await list.getAttribute('open')) === null) await list.locator('summary').click();
  await list.locator(`button[data-subject="${id}"]`).click();
}

/** Pixels of the graph's area that are not its background: the picture is drawn. */
async function drawnPixels(page: Page): Promise<number> {
  const png = await page.locator('.focus .graph-canvas').screenshot();
  return page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('no 2D context to decode the screenshot');
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    const [r, g, b] = [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0];
    let other = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (Math.abs((data[i] ?? 0) - r) + Math.abs((data[i + 1] ?? 0) - g) + Math.abs((data[i + 2] ?? 0) - b) > 30) other++;
    }
    return other;
  }, png.toString('base64'));
}

const ids = (subjects: readonly { qid: string }[]) => subjects.map((s) => s.qid);

test('Focus shows a subject\'s surroundings one and two steps away, goes Back through three subjects, and keeps the heaviest 150 saying how many are hidden', async ({ context, extensionId }) => {
  test.setTimeout(180_000);
  const fillCode = await bundle('focus-fill.ts');
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 860 });
  const dashboard = `chrome-extension://${extensionId}/dashboard.html`;
  await page.goto(`${dashboard}#/import`);
  await page.evaluate(fillCode);
  const filled = await page.evaluate(() => (globalThis as unknown as { focusFill: FocusFill }).focusFill.fill());
  expect(filled).toEqual({ pages: 171, visits: 488 });

  await test.step('a subject\'s panel in Explore opens Focus on it', async () => {
    await page.evaluate((hash) => { location.hash = hash; }, `#/explore?subject=${FARO.qid}`);
    await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText('Faro', { timeout: 60_000 });
    await panel(page).getByRole('link', { name: 'Focus on its surroundings' }).click();
    await expect(page).toHaveURL(new RegExp(`#/focus\\?subject=${FARO.qid}$`));
    await expect(page.locator('#view-title')).toHaveText('Focus');
    await centredOn(page, 'Faro');
  });

  await test.step('two steps away: the three subjects one step away and the three two steps away, not the one three steps away nor those apart', async () => {
    await expect(statusOf(page)).toHaveText('Faro · 3 subjects one step away · 3 two steps away');
    expect((await listed(page, 1)).sort()).toEqual(ids(ONE_STEP).sort());
    expect((await listed(page, 2)).sort()).toEqual(ids(TWO_STEPS).sort());
    const all = [...(await listed(page, 1)), ...(await listed(page, 2))];
    for (const outside of [THREE_STEPS, ...APART, PORTO]) expect(all).not.toContain(outside.qid);
    await expect(focusView(page).locator('.focus-hidden')).toHaveCount(0);
    await expect.poll(() => drawnPixels(page), { message: 'the picture is drawn' }).toBeGreaterThan(200);
    // The panel is Explore's, with its reasons.
    await expect(panel(page).getByRole('button', { name: 'You opened Scogliera from it once' })).toBeVisible();
  });

  await test.step('one step away: only the three subjects one step away', async () => {
    await focusView(page).getByRole('radio', { name: 'One step' }).check();
    await expect(page).toHaveURL(new RegExp(`#/focus\\?subject=${FARO.qid}&steps=1$`));
    await expect(statusOf(page)).toHaveText('Faro · 3 subjects one step away');
    expect((await listed(page, 1)).sort()).toEqual(ids(ONE_STEP).sort());
    expect(await listed(page, 2)).toEqual([]);
    // Back again to two steps, which a change of reach does not add to the history.
    await focusView(page).getByRole('radio', { name: 'Two steps' }).check();
    await expect(page).toHaveURL(new RegExp(`#/focus\\?subject=${FARO.qid}$`));
    await expect(statusOf(page)).toHaveText('Faro · 3 subjects one step away · 3 two steps away');
    await expect(focusView(page).getByRole('button', { name: 'Back to the previous subject' })).toBeDisabled();
  });

  const [scogliera] = ONE_STEP;
  const [alga] = TWO_STEPS;

  await test.step('moving through three subjects, by the list and by the panel\'s connections, and Back through them to the first', async () => {
    await moveByList(page, scogliera.qid);
    await centredOn(page, 'Scogliera');
    await expect(page).toHaveURL(new RegExp(`#/focus\\?subject=${scogliera.qid}$`));
    // Around Scogliera: Faro and Alga one step away; Marea and Gabbiano (through Faro) and Perla (through Alga) two.
    expect((await listed(page, 1)).sort()).toEqual([FARO.qid, alga.qid].sort());
    expect((await listed(page, 2)).sort()).toEqual([ONE_STEP[1].qid, ONE_STEP[2].qid, THREE_STEPS.qid].sort());

    await panel(page).getByRole('button', { name: 'You opened Alga from it once' }).click();
    await centredOn(page, 'Alga');
    await expect(page).toHaveURL(new RegExp(`#/focus\\?subject=${alga.qid}$`));

    await moveByList(page, THREE_STEPS.qid);
    await centredOn(page, 'Perla');
    await expect(statusOf(page)).toHaveText('Perla · 1 subject one step away · 1 two steps away');

    for (const [back, id] of [['Alga', alga.qid], ['Scogliera', scogliera.qid], ['Faro', FARO.qid]] as const) {
      await focusView(page).getByRole('button', { name: `Back to ${back}` }).click();
      await centredOn(page, back);
      await expect(page).toHaveURL(new RegExp(`#/focus\\?subject=${id}$`));
    }
    await expect(focusView(page).getByRole('button', { name: 'Back to the previous subject' })).toBeDisabled();
    // The browser's own Back leaves Focus for Explore, where it was opened from.
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`#/explore\\?subject=${FARO.qid}$`));
    await page.goForward();
    await centredOn(page, 'Faro');
  });

  await test.step('around a subject with 160 neighbours, the 149 heaviest are shown with it and the 11 others are counted as hidden', async () => {
    // As the Library and the popup will open it: by its address.
    await page.evaluate((hash) => { location.hash = hash; }, `#/focus?subject=${PORTO.qid}`);
    await centredOn(page, 'Porto');
    await expect(statusOf(page)).toHaveText('Porto · 149 subjects one step away · 0 two steps away');
    expect((await listed(page, 1)).sort()).toEqual(ids(HEAVY).sort());
    const shown = await listed(page, 1);
    for (const light of LIGHT) expect(shown).not.toContain(light.qid);
    await expect(focusView(page).locator('.focus-hidden')).toHaveText(
      '11 more neighbours, with weaker connections, are hidden: Focus shows at most 150 subjects, the strongest 149 of 160 neighbours here.',
    );
    // The panel still lists every connection, the hidden ones too.
    await expect(panel(page).getByRole('region', { name: 'Trails' }).getByRole('button')).toHaveCount(160);
  });

  await page.close();
});
