// The dashboard's shell (BRIEF.md section 11) as built: tabs with their address in the hash,
// a boundary per view, counts that follow live tracking, the theme, toasts and the confirm
// dialog. Failing views and calls to toasts and dialogs come from dashboard-harness.tsx, bundled
// here and run in the dashboard page: the extension carries no test hook.

import type { BrowserContext, Page } from '@playwright/test';
import { build } from 'esbuild';
import { join } from 'node:path';
import type { DashboardHarness } from './dashboard-harness';
import { expect, root, test } from './harness';

const TABS = [
  ['map', 'Map'],
  ['explore', 'Explore'],
  ['focus', 'Focus'],
  ['trails', 'Trails'],
  ['library', 'Library'],
  ['reading', 'Reading list'],
  ['import', 'Import'],
  ['settings', 'Settings'],
] as const;

/** The tabs whose view is built, and what each shows on an empty archive; the others show a placeholder. */
const BUILT = new Map<string, (page: Page) => Promise<void>>([
  ['map', (page) => expect(page.getByRole('heading', { level: 3, name: 'Nothing to map yet' })).toBeVisible()],
  ['import', (page) => expect(page.locator('main').getByRole('button').first()).toBeVisible()],
  ['explore', (page) => expect(page.getByRole('heading', { level: 3, name: 'Nothing to draw yet' })).toBeVisible()],
  ['focus', (page) => expect(page.getByRole('heading', { level: 3, name: 'Nothing to draw yet' })).toBeVisible()],
  ['library', (page) => expect(page.getByRole('heading', { level: 3, name: 'The Library is empty' })).toBeVisible()],
  ['trails', (page) => expect(page.getByRole('heading', { level: 3, name: 'No trails yet' })).toBeVisible()],
  ['settings', (page) => expect(page.getByRole('checkbox', { name: 'Pause everything' })).toBeVisible()],
  ['reading', (page) => expect(page.getByRole('heading', { level: 3, name: 'Your reading list is empty' })).toBeVisible()],
]);

const ENTROPIA = 'https://it.wikipedia.org/wiki/Entropia';
const CALORE = 'https://it.wikipedia.org/wiki/Calore';
const TRECCANI_ENTROPIA = 'https://www.treccani.it/enciclopedia/entropia/';

interface Global {
  dashboardHarness: DashboardHarness;
}

let harnessCode: string | undefined;

async function harnessBundle(): Promise<string> {
  if (harnessCode === undefined) {
    const bundle = await build({
      entryPoints: [join(root, 'tests', 'e2e', 'dashboard-harness.tsx')],
      bundle: true,
      write: false,
      format: 'iife',
      target: 'chrome120',
      logLevel: 'warning',
    });
    harnessCode = bundle.outputFiles[0]?.text;
    if (harnessCode === undefined) throw new Error('esbuild wrote no bundle');
  }
  return harnessCode;
}

async function openDashboard(context: BrowserContext, extensionId: string, hash = ''): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/dashboard.html${hash}`);
  return page;
}

/** The heading of the view shown, and the tab marked as the current one. */
async function expectTab(page: Page, id: string, label: string): Promise<void> {
  await expect(page).toHaveURL(new RegExp(`#/${id}$`));
  await expect(page.locator('#view-title')).toHaveText(label);
  await expect(page.getByRole('navigation', { name: 'Views' }).locator('[aria-current="page"]')).toHaveText(label);
}

test('each tab opens by its address and shows its view, no placeholder left', async ({ context, extensionId }) => {
  for (const [id, label] of TABS) {
    // A page loaded at the address, not a hash change in a page already open.
    const page = await openDashboard(context, extensionId, `#/${id}`);
    await expectTab(page, id, label);
    const placeholder = page.getByRole('heading', { level: 3, name: `${label} is not built yet` });
    const shown = BUILT.get(id);
    if (shown) await shown(page);
    else await expect(placeholder).toBeVisible();
    await expect(placeholder).toHaveCount(BUILT.has(id) ? 0 : 1);
    await page.close();
  }
});

test('each tab opens by a click, and Back and Forward move between the tabs opened', async ({ context, extensionId }) => {
  const page = await openDashboard(context, extensionId);
  // An address naming no tab opens Map, the first view, and is replaced rather than kept in history.
  await expectTab(page, 'map', 'Map');
  const nav = page.getByRole('navigation', { name: 'Views' });
  for (const [id, label] of TABS.slice(1)) {
    await nav.getByRole('link', { name: label, exact: true }).click();
    await expectTab(page, id, label);
  }
  await page.goBack();
  await expectTab(page, 'import', 'Import');
  await page.goBack();
  await expectTab(page, 'reading', 'Reading list');
  await page.goForward();
  await expectTab(page, 'import', 'Import');

  await page.goto(`chrome-extension://${extensionId}/dashboard.html#/nowhere`);
  await expectTab(page, 'map', 'Map');
  await page.reload();
  await expectTab(page, 'map', 'Map');
});

test('a view that throws shows its message while the other views and the counts work', async ({ context, extensionId }) => {
  const page = await openDashboard(context, extensionId);
  await page.evaluate(await harnessBundle());
  const nav = page.getByRole('navigation', { name: 'Views' });
  const alert = page.locator('main').getByRole('alert');

  // Thrown while rendering.
  await nav.getByRole('link', { name: 'Explore', exact: true }).click();
  await expect(alert).toContainText('Explore stopped working');
  await expect(alert).toContainText('Explore broke on purpose');
  await expect(page.getByText('Nothing recorded yet')).toBeVisible();

  await nav.getByRole('link', { name: 'Trails', exact: true }).click();
  await expectTab(page, 'trails', 'Trails');
  await expect(alert).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'No trails yet' })).toBeVisible();

  // Thrown by a failed read of the archive.
  await nav.getByRole('link', { name: 'Library', exact: true }).click();
  await expect(alert).toContainText('Library stopped working');
  await expect(alert).toContainText('Library could not read on purpose');

  await nav.getByRole('link', { name: 'Map', exact: true }).click();
  await expect(alert).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Nothing to map yet' })).toBeVisible();

  // Opened again, the view tries again and fails again; Retry does the same.
  await page.goBack();
  await expect(alert).toContainText('Library could not read on purpose');
  await alert.getByRole('button', { name: 'Retry' }).click();
  await expect(alert).toContainText('Library could not read on purpose');
});

test('the counts of pages and visits per site update by themselves after live visits', async ({ context, extensionId }) => {
  const dashboard = await openDashboard(context, extensionId);
  await expect(dashboard.getByText('Nothing recorded yet')).toBeVisible();
  const counts = dashboard.getByRole('list', { name: 'Pages and visits per site' });

  const reader = await context.newPage();
  await reader.goto(ENTROPIA);
  await expect(counts.getByRole('listitem')).toHaveText(['Wikipedia 1 page · 1 visit']);

  await reader.goto(TRECCANI_ENTROPIA);
  await reader.goto(CALORE);
  await expect(counts.getByRole('listitem')).toHaveText(['Wikipedia 2 pages · 2 visits', 'Treccani 1 page · 1 visit']);
});

test('the theme follows the system until one is chosen, and the choice lasts', async ({ context, extensionId }) => {
  const page = await openDashboard(context, extensionId);
  const html = page.locator('html');
  const picker = page.getByLabel('Theme');

  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(html).toHaveAttribute('data-theme', 'light');
  await expect(picker).toHaveValue('system');

  await picker.selectOption('dark');
  await expect(html).toHaveAttribute('data-theme', 'dark');
  // The tokens of the dark theme are the ones applied.
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(15, 23, 42)');
  await page.reload();
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await expect(picker).toHaveValue('dark');

  await picker.selectOption('system');
  await expect(html).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(248, 250, 252)');
});

test('a toast shows its message and runs its action; the confirm dialog answers yes only to its button', async ({ context, extensionId }) => {
  const page = await openDashboard(context, extensionId);
  await page.evaluate(await harnessBundle());

  await page.evaluate(() => {
    (globalThis as unknown as Global).dashboardHarness.toast('Page removed', 'Undo');
  });
  const toast = page.getByRole('status').filter({ hasText: 'Page removed' });
  await expect(toast).toBeVisible();
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByText('Page removed')).toHaveCount(0);
  expect(await page.evaluate(() => (globalThis as unknown as Global).dashboardHarness.actions)).toBe(1);

  const ask = () =>
    page.evaluate(() => {
      (globalThis as unknown as Global).dashboardHarness.confirm({
        title: 'Delete everything?',
        message: 'Every page and visit is deleted from this browser.',
        confirm: 'Delete everything',
        danger: true,
      });
    });
  const answers = () => page.evaluate(() => (globalThis as unknown as Global).dashboardHarness.answers);
  const dialog = page.getByRole('dialog', { name: 'Delete everything?' });

  await ask();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Every page and visit is deleted from this browser.');
  // Focus starts on Cancel, so Enter cannot confirm by accident.
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await dialog.getByRole('button', { name: 'Delete everything' }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(answers).toEqual([true]);

  await ask();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect.poll(answers).toEqual([true, false]);

  await ask();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(answers).toEqual([true, false, false]);
});

test('a question asked before the dialog has closed from the last answer stays open until it is answered', async ({ context, extensionId }) => {
  const page = await openDashboard(context, extensionId);
  await page.evaluate(await harnessBundle());
  const first = page.getByRole('dialog', { name: 'Remove this page?' });
  const second = page.getByRole('dialog', { name: 'Delete everything?' });
  const answers = () => page.evaluate(() => (globalThis as unknown as Global).dashboardHarness.answers);

  await page.evaluate(() => {
    (globalThis as unknown as Global).dashboardHarness.confirm({ title: 'Remove this page?', message: 'It leaves the graph.', confirm: 'Remove' });
  });
  await expect(first).toBeVisible();
  // The answer and the next question within one task, before the dialog's effect closes it after
  // the next frame: what a fast caller, or a page whose frames are late, does. Closing it then
  // fires `close` as a later task, when the second question is already showing.
  await page.evaluate(async () => {
    const settle = async (): Promise<void> => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
    };
    const button = [...document.querySelectorAll<HTMLButtonElement>('dialog.confirm button')].find((b) => b.textContent === 'Remove');
    button?.click();
    await settle();
    (globalThis as unknown as Global).dashboardHarness.confirm({
      title: 'Delete everything?',
      message: 'Every page and visit is deleted from this browser.',
      confirm: 'Delete everything',
      danger: true,
    });
    await settle();
  });
  await expect.poll(answers).toEqual([true]);
  await expect(second).toBeVisible();
  // Still open after the late `close` of the first question has had every chance to arrive.
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 200)));
  await expect(second).toBeVisible();
  expect(await answers()).toEqual([true]);
  await second.getByRole('button', { name: 'Delete everything' }).click();
  await expect(second).toBeHidden();
  await expect.poll(answers).toEqual([true, true]);
});
