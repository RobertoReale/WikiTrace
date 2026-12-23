// One look, usable by everyone (PLAN.md task 7.1): every view, empty and with an archive in it, at
// 1440, 1024 and 400 px wide, in the light and the dark theme, must show no horizontal scroll, no
// control without a name, and no keyboard focus that disappears: walking the page with Tab, every
// stop is on screen, not covered, and drawn with a visible focus ring.
//
// Set LOOK_SHOTS to a folder to keep a screenshot of every view in every state, to look at them.

import type { BrowserContext, Page } from '@playwright/test';
import { build } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { identifyPage } from '../../src/core/keys';
import type { ReadingEntry } from '../../src/core/types';
import { generateArchive } from '../fixtures/archive';
import type { GraphFill } from './graph-fill';
import { expect, root, test } from './harness';
import type { ReadingDriver } from './reading-driver';

const WIDTHS = [1440, 1024, 400] as const;
const HEIGHT = 900;
const THEMES = ['light', 'dark'] as const;
type ThemeName = (typeof THEMES)[number];

/** Subjects in the filled archive: enough for every view to have something in it, few enough to draw fast. */
const SUBJECTS = 300;
/** Tab presses at most per page: the Library alone has a stop per row. */
const MAX_STOPS = 80;
/** Roles that are controls, which a screen reader announces by their name. */
const CONTROLS = ['button', 'link', 'checkbox', 'radio', 'switch', 'combobox', 'textbox', 'searchbox', 'slider', 'spinbutton', 'listbox', 'menuitem', 'tab', 'option'];
const ENTROPIA = 'https://it.wikipedia.org/wiki/Entropia';

type ViewId = 'map' | 'explore' | 'focus' | 'trails' | 'library' | 'reading' | 'import' | 'settings' | 'popup';
const VIEWS: readonly ViewId[] = ['map', 'explore', 'focus', 'trails', 'library', 'reading', 'import', 'settings', 'popup'];

interface Global {
  graphFill: GraphFill;
  readingDriver: ReadingDriver;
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

/** Waits until the view has shown what it read, so that what is checked is what stays. */
async function settled(page: Page, view: ViewId, filled: boolean): Promise<void> {
  const main = page.locator('main');
  const timeout = 60_000;
  switch (view) {
    case 'map':
      if (filled) await expect(page.locator('section.map')).toHaveAttribute('data-settled', 'true', { timeout });
      else await expect(main.getByRole('heading', { level: 3, name: 'Nothing to map yet' })).toBeVisible();
      return;
    case 'focus':
      if (filled) await expect(main.locator('.focus-centre')).toBeVisible({ timeout });
      else await expect(main.getByRole('heading', { level: 3, name: 'Nothing to draw yet' })).toBeVisible();
      return;
    case 'explore':
      if (filled) await expect(main.getByRole('status').filter({ hasText: /subjects/ }).first()).toBeVisible({ timeout });
      else await expect(main.getByRole('heading', { level: 3, name: 'Nothing to draw yet' })).toBeVisible();
      return;
    case 'trails':
      if (filled) await expect(page.locator('.trails[aria-busy="false"] h3').first()).toBeVisible({ timeout });
      else await expect(main.getByRole('heading', { level: 3, name: 'No trails yet' })).toBeVisible();
      return;
    case 'library':
      if (filled) await expect(page.locator('.library-count[data-shown]')).not.toHaveAttribute('data-shown', '0', { timeout });
      else await expect(main.getByRole('heading', { level: 3, name: 'The Library is empty' })).toBeVisible();
      return;
    case 'reading':
      if (filled) await expect(page.locator('.reading-count[data-shown]')).not.toHaveAttribute('data-shown', '0', { timeout });
      else await expect(main.getByRole('heading', { level: 3, name: 'Your reading list is empty' })).toBeVisible();
      return;
    case 'import':
      await expect(main.getByRole('button').first()).toBeVisible();
      return;
    case 'settings':
      await expect(page.getByRole('checkbox', { name: 'Pause everything' })).toBeVisible();
      return;
    case 'popup':
      await expect(page.locator('body')).toHaveAttribute('data-ready-at', /^\d+$/, { timeout });
      return;
  }
}

/** The page's width that does not fit, if any. */
function horizontalScroll(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const doc = document.documentElement;
    if (doc.scrollWidth <= doc.clientWidth) return null;
    // Name the widest element, to say where to look.
    let widest = '';
    let right = doc.clientWidth;
    for (const element of document.body.querySelectorAll('*')) {
      const box = element.getBoundingClientRect();
      if (box.right > right + 0.5) {
        right = box.right;
        widest = `${element.tagName.toLowerCase()}.${[...element.classList].join('.')}`;
      }
    }
    return `scrolls by ${String(doc.scrollWidth - doc.clientWidth)} px (widest: ${widest})`;
  });
}

/** Controls the accessibility tree shows without a name. */
async function unnamedControls(page: Page): Promise<string[]> {
  const snapshot = await page.locator('body').ariaSnapshot();
  const unnamed = new RegExp(`^\\s*- (${CONTROLS.join('|')})(?:\\s*\\[[^\\]]*\\])*\\s*(?::.*)?$`);
  return snapshot.split('\n').filter((line) => unnamed.test(line)).map((line) => line.trim());
}

interface Stop {
  /** What the stop is, to name it in a failure. */
  name: string;
  /** Why focus there cannot be seen, or null. */
  problem: string | null;
  /** The same element as the first stop: the walk went round. */
  first: boolean;
}

/** Walks the page with Tab and says, for each stop, whether its focus can be seen. */
async function focusWalk(page: Page): Promise<string[]> {
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.scrollTo(0, 0);
    delete (window as unknown as { lookFirst?: Element }).lookFirst;
  });
  const problems: string[] = [];
  for (let at = 0; at < MAX_STOPS; at++) {
    await page.keyboard.press('Tab');
    const stop = await page.evaluate((): Stop | null => {
      // Inside a shadow root or a frame, focus is on its host: there is none here.
      const element = document.activeElement;
      if (element === null || element === document.body || element === document.documentElement) return null;
      const memory = window as unknown as { lookFirst?: Element };
      const first = memory.lookFirst === element;
      memory.lookFirst ??= element;
      const ownLabel = element instanceof HTMLInputElement || element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement ? (element.labels?.item(0) ?? null) : null;
      const label = element.getAttribute('aria-label') ?? ownLabel?.textContent.trim() ?? element.textContent.trim();
      const kind = element instanceof HTMLInputElement ? `[type=${element.type}]` : '';
      const classes = typeof element.className === 'string' && element.className !== '' ? `.${element.className.split(' ').join('.')}` : '';
      const name = `${element.tagName.toLowerCase()}${kind}${classes} "${label.slice(0, 40)}"`;
      // A control hidden on purpose, such as a file field inside a label styled as a button, is
      // seen through its label.
      const style = getComputedStyle(element);
      const hidden = style.visibility !== 'visible' || Number(style.opacity) === 0;
      const shown = hidden ? ownLabel ?? element.closest('label') : element;
      if (shown === null) return { name, problem: 'is invisible', first };
      const box = shown.getBoundingClientRect();
      if (box.width < 1 || box.height < 1) return { name, problem: 'has no size', first };
      if (box.bottom <= 0 || box.top >= innerHeight || box.right <= 0 || box.left >= innerWidth) return { name, problem: 'is off screen', first };
      const x = Math.min(Math.max(box.left + box.width / 2, 0), innerWidth - 1);
      const y = Math.min(Math.max(box.top + box.height / 2, 0), innerHeight - 1);
      const hit = document.elementFromPoint(x, y);
      if (hit !== null && hit !== shown && !shown.contains(hit) && !hit.contains(shown)) {
        return { name, problem: `is covered by ${hit.tagName.toLowerCase()}.${[...hit.classList].join('.')}`, first };
      }
      // Focus must change how something looks: the control, what it holds (an SVG group draws
      // its ring on a circle) or what holds it (`:focus-within`). Compare with focus taken away.
      const watched: Element[] = [element, ...[...element.querySelectorAll('*')].slice(0, 40)];
      for (let up = element.parentElement; up !== null && up !== document.body; up = up.parentElement) watched.push(up);
      const KEYS = ['outlineStyle', 'outlineWidth', 'outlineColor', 'boxShadow', 'borderTopColor', 'borderBottomColor', 'backgroundColor', 'color', 'textDecorationLine', 'stroke', 'strokeWidth', 'fill'] as const;
      const looks = (): string => watched.map((node) => { const s = getComputedStyle(node); return KEYS.map((key) => s[key]).join('|'); }).join('#');
      const focused = looks();
      (element as HTMLElement).blur();
      const unfocused = looks();
      (element as HTMLElement).focus({ preventScroll: true });
      if (focused === unfocused) return { name, problem: 'shows no focus', first };
      return { name, problem: null, first };
    });
    // Past the last stop, focus leaves the page: the walk is over.
    if (stop === null) break;
    if (stop.first) break;
    if (stop.problem !== null) problems.push(`${stop.name} ${stop.problem}`);
  }
  return problems;
}

async function openView(context: BrowserContext, extensionId: string, view: ViewId, focusOn?: string): Promise<Page> {
  // Opened last: reading the page records a visit, and the archive is no longer empty.
  let address = `dashboard.html#/${view}`;
  if (view === 'popup') address = `popup.html?tab=${String(await pageTab(context, extensionId))}`;
  // Focus on a subject with many neighbours: without one it only asks for a subject.
  else if (view === 'focus' && focusOn !== undefined) address = `dashboard.html#/focus?subject=${focusOn}`;
  const page = await context.newPage();
  await page.setViewportSize({ width: WIDTHS[0], height: HEIGHT });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`chrome-extension://${extensionId}/${address}`);
  return page;
}

async function setTheme(page: Page, theme: ThemeName): Promise<void> {
  await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

/** Every view, at every width, in both themes: what is wrong, one line each. */
async function lookAtEverything(context: BrowserContext, extensionId: string, state: 'empty' | 'filled', focusOn?: string): Promise<string[]> {
  const shots = process.env['LOOK_SHOTS'];
  if (shots !== undefined) mkdirSync(shots, { recursive: true });
  const problems: string[] = [];
  for (const view of VIEWS) {
    const page = await openView(context, extensionId, view, focusOn);
    await settled(page, view, state === 'filled');
    for (const theme of THEMES) {
      await setTheme(page, theme);
      for (const width of WIDTHS) {
        const where = `${state} ${view} ${theme} ${String(width)}px`;
        await page.setViewportSize({ width, height: HEIGHT });
        await settled(page, view, state === 'filled');
        // The last walk left focus somewhere; the screenshot shows the page as it opens.
        await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
        if (shots !== undefined) await page.screenshot({ path: join(shots, `${state}-${view}-${theme}-${String(width)}.png`), fullPage: view !== 'trails' });
        const scroll = await horizontalScroll(page);
        if (scroll !== null) problems.push(`${where}: the page ${scroll}`);
        for (const line of await unnamedControls(page)) problems.push(`${where}: unnamed control ${line}`);
        for (const line of await focusWalk(page)) problems.push(`${where}: focus on ${line}`);
      }
    }
    await page.close();
  }
  return problems;
}

/** A bench page in a tab of its own, for the popup to describe: the id of that tab. */
async function pageTab(context: BrowserContext, extensionId: string): Promise<number> {
  const article = await context.newPage();
  await article.goto(ENTROPIA);
  const helper = await context.newPage();
  await helper.goto(`chrome-extension://${extensionId}/dashboard.html#/import`);
  await helper.evaluate(await bundle('reading-driver.ts'));
  const id = await helper.evaluate((url) => (globalThis as unknown as Global).readingDriver.tabOf(url), ENTROPIA);
  await helper.close();
  return id;
}

/** The Wikidata item of a hub of the filled archive, which graph-fill.ts generates the same way. */
function hubSubject(): string {
  const { archive, truth } = generateArchive({ seed: 1, subjects: SUBJECTS });
  const hubs = new Set(truth.hubs);
  const qid = archive.facts.find((facts) => hubs.has(facts.key) && facts.qid !== undefined)?.qid;
  if (qid === undefined) throw new Error('the archive has no hub with a Wikidata item');
  return qid;
}

test.describe('one look, usable by everyone', () => {
  // 9 views, 3 widths, 2 themes, a walk with Tab each.
  test.setTimeout(600_000);

  test('every view, empty, at three widths in both themes: no horizontal scroll, no unnamed control, no focus lost', async ({ context, extensionId }) => {
    const problems = await lookAtEverything(context, extensionId, 'empty');
    expect(problems, problems.join('\n')).toEqual([]);
  });

  test('every view, with an archive, at three widths in both themes: no horizontal scroll, no unnamed control, no focus lost', async ({ context, extensionId }) => {
    const helper = await context.newPage();
    await helper.goto(`chrome-extension://${extensionId}/dashboard.html#/import`);
    await helper.evaluate(await bundle('graph-fill.ts'));
    await helper.evaluate((subjects) => (globalThis as unknown as Global).graphFill.fill(subjects), SUBJECTS);
    await helper.evaluate(await bundle('reading-driver.ts'));
    const now = Date.now();
    const entry = (url: string, title: string, rest: Partial<ReadingEntry>): ReadingEntry => {
      const identity = identifyPage(url);
      if (identity === null) throw new Error(`${url} is no tracked page`);
      return { key: identity.key, url, title, category: '', savedAt: now - 3_600_000, ...rest };
    };
    const entries = [
      entry('https://it.wikipedia.org/wiki/Termodinamica', 'Termodinamica', { category: 'Fisica' }),
      entry('https://en.wikipedia.org/wiki/Thermodynamics_of_very_long_titles_that_wrap_on_a_narrow_screen', 'Thermodynamics of very long titles that wrap on a narrow screen', { readAt: now - 600_000 }),
    ];
    await helper.evaluate((list) => (globalThis as unknown as Global).readingDriver.seed(list), entries);
    await helper.close();
    const problems = await lookAtEverything(context, extensionId, 'filled', hubSubject());
    expect(problems, problems.join('\n')).toEqual([]);
  });
});
