// The Library (PLAN.md task 6.1, BRIEF.md section 11) in the built extension. On `large`, the
// archive of BRIEF.md section 12's budgets: fewer than 100 rows in the page at any time, typing in
// search to results within 150 ms, removal and Undo, a removal that a history import does not
// undo, and the whole Library used from the keyboard alone. On an empty archive: adding a list of
// addresses, with a report of what was not recognised.
//
// A probe every page gets before its own scripts counts the table's rows at every change of the
// page, so "at any time" means every mutation, not a few samples; and it times each key press in
// the search box to the frame painted once the rows shown answer the new text (the status's
// `data-query`).

import type { Locator, Page } from '@playwright/test';
import { build } from 'esbuild';
import { join } from 'node:path';
import type { GraphFill } from './graph-fill';
import { expect, root, test } from './harness';
import type { LibraryDriver } from './library-driver';

/** BRIEF.md section 12: typing in search to results. */
const SEARCH_BUDGET_MS = 150;
/** PLAN.md task 6.1: rows in the page at any time. */
const MAX_ROWS = 100;

interface Probe {
  /** The most rows the table ever held at once. */
  maxRows: number;
  /** When each key was pressed in the search box. */
  keys: number[];
  /** Each search the rows answered, when the status said so, and the frame after it painted. */
  answers: { query: string; at: number; painted: number }[];
}

interface Global {
  graphFill: GraphFill;
  libraryDriver: LibraryDriver;
  libraryProbe: Probe;
}

/** Installed in every page before its own scripts. Serialised by Playwright: it uses nothing from outside. */
function installProbe(): void {
  const probe: Probe = { maxRows: 0, keys: [], answers: [] };
  (globalThis as unknown as { libraryProbe: Probe }).libraryProbe = probe;
  addEventListener(
    'keydown',
    (event) => {
      if (event.target instanceof HTMLInputElement && event.target.classList.contains('library-search')) probe.keys.push(performance.now());
    },
    true,
  );
  const start = (): void => {
    new MutationObserver((records) => {
      const rows = document.querySelectorAll('.library-table tbody tr[data-key]').length;
      if (rows > probe.maxRows) probe.maxRows = rows;
      for (const record of records) {
        if (record.type !== 'attributes' || record.attributeName !== 'data-query') continue;
        const target = record.target as HTMLElement;
        const query = target.getAttribute('data-query') ?? '';
        const at = performance.now();
        // The frame that shows the answer is painted after this animation frame's callbacks.
        requestAnimationFrame(() => {
          setTimeout(() => {
            probe.answers.push({ query, at, painted: performance.now() });
          }, 0);
        });
      }
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-query', 'data-index'] });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
}

let driverCode: string | undefined;

async function driver(): Promise<string> {
  if (driverCode === undefined) {
    const bundle = await build({
      entryPoints: [join(root, 'tests', 'e2e', 'library-driver.ts')],
      bundle: true,
      write: false,
      format: 'iife',
      target: 'chrome120',
      logLevel: 'warning',
    });
    driverCode = bundle.outputFiles[0]?.text;
    if (driverCode === undefined) throw new Error('esbuild wrote no bundle');
  }
  return driverCode;
}

function probeOf(page: Page): Promise<Probe> {
  return page.evaluate(() => (globalThis as unknown as Global).libraryProbe);
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[middle] ?? Infinity) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

/** The Library of a dashboard page. */
class Library {
  constructor(readonly page: Page) {}

  get main(): Locator {
    return this.page.locator('main');
  }
  get search(): Locator {
    return this.main.getByRole('searchbox', { name: 'Search pages' });
  }
  get count(): Locator {
    return this.main.locator('.library-count');
  }
  get scroller(): Locator {
    return this.main.locator('.library-scroll');
  }
  get rows(): Locator {
    return this.main.locator('.library-table tbody tr[data-key]');
  }
  row(key: string): Locator {
    return this.main.locator(`.library-table tbody tr[data-key="${key}"]`);
  }
  get toast(): Locator {
    return this.page.locator('.toasts .toast').filter({ hasText: /^Removed / });
  }

  async open(): Promise<void> {
    await this.page.evaluate(() => { location.hash = '#/library'; });
    await expect(this.page.locator('#view-title')).toHaveText('Library');
  }

  /** How many rows the filters let in, once the rows shown answer `query`. */
  async shownFor(query: string): Promise<number> {
    await expect(this.count).toHaveAttribute('data-query', query, { timeout: 30_000 });
    return Number(await this.count.getAttribute('data-shown'));
  }

  /** The keys of the rows in the page, in order. */
  async keys(): Promise<string[]> {
    return this.rows.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-key') ?? ''));
  }

  /** What the active element is: a row's index, or a description of a control. */
  async focused(): Promise<{ index: number | null; label: string }> {
    return this.page.evaluate(() => {
      const element = document.activeElement as HTMLElement | null;
      const index = element?.matches('tr[data-index]') ? Number(element.dataset['index']) : null;
      const label = element ? `${element.tagName.toLowerCase()}:${element.getAttribute('aria-label') ?? element.textContent.trim().slice(0, 40)}` : '';
      return { index, label };
    });
  }

  /** Presses `key` until `done` holds, at most `limit` times. */
  async pressUntil(key: string, done: (focused: { index: number | null; label: string }) => boolean, limit = 40): Promise<void> {
    for (let i = 0; i < limit; i++) {
      await this.page.keyboard.press(key);
      if (done(await this.focused())) return;
    }
    throw new Error(`${key} pressed ${String(limit)} times without reaching the control: at ${(await this.focused()).label}`);
  }
}

test('the Library on large: fewer than 100 rows at any time, search within the budget, removal with Undo, a removal an import keeps, and the keyboard alone', async ({ context, extensionId }) => {
  // Storing `large` takes about half a minute; the steps after it some more.
  test.setTimeout(600_000);
  await context.addInitScript(installProbe);
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`chrome-extension://${extensionId}/dashboard.html#/import`);
  await page.evaluate(await driver());
  const filled = await page.evaluate(() => (globalThis as unknown as Global).graphFill.fill('large'));
  console.log(`stored ${String(filled.pages)} pages and ${String(filled.visits)} visits in ${filled.took.toFixed(0)} ms`);
  const library = new Library(page);
  const call = <K extends keyof LibraryDriver>(name: K, ...args: Parameters<LibraryDriver[K]>) =>
    page.evaluate(([n, a]) => ((globalThis as unknown as Global).libraryDriver[n] as (...x: unknown[]) => Promise<unknown>)(...a), [name, args] as const);

  await test.step('every page is listed, and scrolling through them keeps fewer than 100 rows in the page', async () => {
    const opened = Date.now();
    await library.open();
    expect(await library.shownFor('')).toBe(filled.pages);
    console.log(`the Library listed ${String(filled.pages)} pages ${String(Date.now() - opened)} ms after the tab was opened`);
    expect(await library.rows.count()).toBeGreaterThan(5);
    for (const fraction of [0.25, 0.5, 0.75, 1]) {
      // The row at the top of the view, under the sticky header, is the scroll over ROW_HEIGHT (48 px).
      const top = await library.scroller.evaluate((element, f) => {
        element.scrollTop = element.scrollHeight * f;
        return element.scrollTop;
      }, fraction);
      const expected = fraction === 1 ? filled.pages - 1 : Math.floor(top / 48);
      await expect(library.main.locator(`.library-table tbody tr[data-index="${String(expected)}"]`)).toHaveCount(1);
      expect(await library.rows.count()).toBeLessThan(MAX_ROWS);
    }
    await library.scroller.evaluate((element) => { element.scrollTop = 0; });
    await expect(library.main.locator('.library-table tbody tr[data-index="0"]')).toHaveCount(1);
  });

  await test.step('typing in search shows the results within 150 ms, found without accents', async () => {
    await library.search.click();
    // "Università di …", typed without its accent, one key at a time; then cleared, then another.
    const before = (await probeOf(page)).keys.length;
    for (let typed = 1; typed <= 'universita'.length; typed++) {
      await page.keyboard.press('universita'.charAt(typed - 1));
      await library.shownFor('universita'.slice(0, typed));
    }
    expect(await library.shownFor('universita')).toBeGreaterThan(0);
    const found = await library.rows.evaluateAll((rows) => rows.map((row) => (row.querySelector('th')?.textContent ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()));
    expect(found.length).toBeGreaterThan(0);
    for (const text of found) expect(text).toContain('universita');
    // Each key once the last one's answer is shown, so that no two are timed together.
    for (let left = 'universita'.length - 1; left >= 0; left--) {
      await page.keyboard.press('Backspace');
      await library.shownFor('universita'.slice(0, left));
    }
    expect(await library.shownFor('')).toBe(filled.pages);
    for (let typed = 1; typed <= 'partito'.length; typed++) {
      await page.keyboard.press('partito'.charAt(typed - 1));
      await library.shownFor('partito'.slice(0, typed));
    }
    expect(await library.shownFor('partito')).toBeGreaterThan(0);

    const probe = await probeOf(page);
    const keys = probe.keys.slice(before);
    const answers = probe.answers.slice(-keys.length);
    expect(answers.length, 'one answer per key pressed').toBe(keys.length);
    const times = answers.map((answer, i) => answer.painted - (keys[i] ?? Infinity));
    console.log(`search, key press to results painted (ms): ${times.map((t) => t.toFixed(0)).join(', ')}; median ${median(times).toFixed(1)}, longest ${Math.max(...times).toFixed(1)}`);
    // A median, as in record.spec.ts: one key press measures the machine's load as much as the code.
    expect(median(times)).toBeLessThanOrEqual(SEARCH_BUDGET_MS);
    await library.search.fill('');
    expect(await library.shownFor('')).toBe(filled.pages);
  });

  await test.step('a removed page goes with its visits, and Undo brings it back as it was', async () => {
    const [key] = await library.keys();
    if (key === undefined) throw new Error('no row');
    const before = await call('page', key);
    expect(before).not.toBeNull();
    await library.row(key).getByRole('checkbox').check();
    await library.main.getByRole('toolbar', { name: 'Selected pages' }).getByRole('button', { name: 'Remove' }).click();
    await expect(library.row(key)).toHaveCount(0);
    await expect(library.toast).toBeVisible();
    await expect.poll(() => call('page', key)).toBeNull();
    expect(await library.shownFor('')).toBe(filled.pages - 1);
    await library.toast.getByRole('button', { name: 'Undo' }).click();
    await expect(library.row(key)).toHaveCount(1);
    expect(await call('page', key)).toEqual(before);
    expect(await call('removedAt', key)).toBeNull();
    expect(await library.shownFor('')).toBe(filled.pages);
  });

  await test.step('a page removed after Chrome saw it is not brought back by importing history', async () => {
    const [, key] = await library.keys();
    if (key === undefined) throw new Error('no row');
    const url = await library.row(key).locator('th a').getAttribute('href');
    if (url === null) throw new Error('no address');
    await call('addToHistory', [url]);
    await expect.poll(() => call('historyHas', [url]), { timeout: 60_000 }).toBe(true);

    await library.row(key).getByRole('checkbox').check();
    await library.main.getByRole('toolbar', { name: 'Selected pages' }).getByRole('button', { name: 'Remove' }).click();
    await expect(library.row(key)).toHaveCount(0);
    await expect.poll(() => call('removedAt', key)).not.toBeNull();

    await page.evaluate(() => { location.hash = '#/import'; });
    await page.getByRole('button', { name: "Scan Chrome's history" }).click();
    // History holds this one visit, which the preview counts as neither new nor known, so its site
    // starts unchosen; choosing it imports it anyway.
    const preview = page.getByRole('table', { name: "What Chrome's history holds, site by site" });
    await expect(preview.locator('tbody tr')).toHaveCount(1, { timeout: 30_000 });
    const cells = (await preview.locator('tbody tr').locator('th, td').allInnerTexts()).map((text) => text.trim());
    expect([cells[1], cells[2], cells[5], cells[6]]).toEqual(['1', '1', '0', '0']);
    await preview.locator('tbody tr').getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Import the chosen sites' }).click();
    const report = page.getByRole('region', { name: 'Import complete' });
    await expect(report).toBeVisible({ timeout: 30_000 });
    await expect(report).toContainText('Added: 0 visits');
    await expect(report).toContainText('Skipped because removed: 1 visit');
    expect(await call('page', key)).toBeNull();

    await library.open();
    expect(await library.shownFor('')).toBe(filled.pages - 1);
    await expect(library.row(key)).toHaveCount(0);

    // This page's probe has seen the scrolling, the search and both removals; the reload below starts another.
    const probe = await probeOf(page);
    console.log(`rows in the page at most, before the reload: ${String(probe.maxRows)}`);
    expect(probe.maxRows).toBeLessThan(MAX_ROWS);
  });

  await test.step('the keyboard alone searches, moves, selects, sets a topic, removes, undoes, sorts and shows a page in the graph', async () => {
    await page.reload();
    await expect(page.locator('#view-title')).toHaveText('Library');
    await page.evaluate(await driver());
    expect(await library.shownFor('')).toBe(filled.pages - 1);
    const { keyboard } = page;

    // `/` goes to the search.
    await keyboard.press('/');
    await expect(library.search).toBeFocused();
    await keyboard.type('universita');
    const matching = await library.shownFor('universita');
    expect(matching).toBeGreaterThan(3);

    // Tab reaches the table, the arrows and Home, End, Page Down move between rows.
    await library.pressUntil('Tab', (focused) => focused.index !== null);
    expect((await library.focused()).index).toBe(0);
    await keyboard.press('ArrowDown');
    await keyboard.press('ArrowDown');
    expect((await library.focused()).index).toBe(2);
    await keyboard.press('End');
    await expect.poll(async () => (await library.focused()).index).toBe(matching - 1);
    await keyboard.press('Home');
    await expect.poll(async () => (await library.focused()).index).toBe(0);
    await keyboard.press('PageDown');
    await expect.poll(async () => (await library.focused()).index ?? 0).toBeGreaterThan(2);
    await keyboard.press('Home');
    await expect.poll(async () => (await library.focused()).index).toBe(0);

    // Space selects; two pages get a topic through the toolbar.
    const [first, , third] = await library.keys();
    if (first === undefined || third === undefined) throw new Error('too few rows');
    await keyboard.press('Space');
    await keyboard.press('ArrowDown');
    await keyboard.press('ArrowDown');
    await keyboard.press('Space');
    await expect(library.row(first)).toHaveAttribute('aria-selected', 'true');
    await expect(library.row(third)).toHaveAttribute('aria-selected', 'true');
    await expect(library.main.locator('.library-selected')).toHaveText('2 pages selected');
    await library.pressUntil('Shift+Tab', (focused) => focused.label.startsWith('select:'));
    // On a closed list, a letter picks the first option it starts: "History & war".
    await keyboard.press('h');
    await keyboard.press('Tab');
    expect((await library.focused()).label).toBe('button:Set topic');
    await keyboard.press('Enter');
    await expect(library.row(first).locator('.library-topic')).toHaveText('History & war · yours');
    await expect(library.row(third).locator('.library-topic')).toHaveText('History & war · yours');
    expect(await call('override', first)).toBe('history');

    // Delete removes the selected pages, Ctrl+Z puts them back.
    await library.pressUntil('Tab', (focused) => focused.index !== null);
    await keyboard.press('Delete');
    await expect(library.row(first)).toHaveCount(0);
    await expect(library.row(third)).toHaveCount(0);
    // Undo is offered once both are removed, by the message.
    await expect(library.toast).toContainText('Removed 2 pages.');
    expect(await call('page', first)).toBeNull();
    await expect.poll(async () => (await library.focused()).index).not.toBeNull();
    await keyboard.press('Control+z');
    await expect(library.row(first)).toHaveCount(1);
    await expect(library.row(third)).toHaveCount(1);
    expect(await call('page', first)).not.toBeNull();

    // A column's header sorts by it.
    await library.pressUntil('Shift+Tab', (focused) => focused.label === 'button:Visits');
    await keyboard.press('Enter');
    await expect(library.main.locator('th.library-visits')).toHaveAttribute('aria-sort', 'descending');
    const visits = await library.rows.locator('.library-visits').allInnerTexts();
    const numbers = visits.map((text) => Number(text.replace(/,/g, '')));
    expect(numbers).toEqual([...numbers].sort((a, b) => b - a));

    // Tab goes into the row in focus: its checkbox, its page, and Show in graph.
    await library.pressUntil('Tab', (focused) => focused.index !== null);
    await library.pressUntil('Tab', (focused) => focused.label.startsWith('a:Show '), 3);
    await keyboard.press('Enter');
    await expect(page.locator('#view-title')).toHaveText('Explore');
    expect(page.url()).toMatch(/#\/explore\?subject=[^&]+$/);

    const probe = await probeOf(page);
    console.log(`rows in the page at most, after the reload: ${String(probe.maxRows)}`);
    expect(probe.maxRows).toBeGreaterThan(5);
    expect(probe.maxRows).toBeLessThan(MAX_ROWS);
  });
});

test('adding a list of addresses records the pages it names and reports the lines it does not recognise', async ({ context, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/dashboard.html#/import`);
  await page.evaluate(await driver());
  await page.evaluate(() => (globalThis as unknown as Global).libraryDriver.lookupsOff());
  const library = new Library(page);
  await library.open();
  await expect(library.main.getByRole('heading', { name: 'The Library is empty' })).toBeVisible();

  // On an empty Library the form is open: it is one of the two ways in.
  await library.main.getByRole('textbox', { name: /^Addresses of/ }).fill(
    [
      'https://it.wikipedia.org/wiki/Entropia',
      'it.wikipedia.org/wiki/Entropia',
      'https://www.treccani.it/enciclopedia/entropia/',
      'https://it.wikipedia.org/wiki/Speciale:Ricerca',
      'https://example.com/not-ours',
      'nonsense',
    ].join('\n'),
  );
  await library.main.getByRole('button', { name: 'Add', exact: true }).click();
  const report = library.main.getByRole('status', { name: 'What was added' });
  await expect(report).toContainText('Added 3 pages; 1 address repeated a page above.');
  await expect(report).toContainText('Not recognised, 2 lines');
  await expect(report.getByRole('listitem')).toHaveText(['https://example.com/not-ours', 'nonsense']);
  await expect(library.main.getByRole('textbox', { name: /^Addresses of/ })).toHaveValue('https://example.com/not-ours\nnonsense');

  // The search page is not an article: listed only when other pages are asked for.
  expect(await library.shownFor('')).toBe(2);
  await expect(library.row('wiki:it:Speciale:Ricerca')).toHaveCount(0);
  await library.main.getByRole('checkbox', { name: /Show other pages/ }).check();
  await expect(library.row('wiki:it:Speciale:Ricerca')).toHaveCount(1);
  await expect(library.row('wiki:it:Speciale:Ricerca').locator('.library-graph')).toHaveText('Not in the graph');
  expect(await page.evaluate(() => (globalThis as unknown as Global).libraryDriver.page('wiki:it:Entropia'))).toMatchObject({ visitCount: 1 });

  // Adding a page already there leaves it as it was.
  await library.main.getByRole('textbox', { name: /^Addresses of/ }).fill('https://it.wikipedia.org/wiki/Entropia');
  await library.main.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(report).toContainText('Added 0 pages; 1 was already in the Library.');
  expect(await page.evaluate(() => (globalThis as unknown as Global).libraryDriver.page('wiki:it:Entropia'))).toMatchObject({ visitCount: 1 });
});
