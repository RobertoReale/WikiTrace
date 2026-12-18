import { chromium, expect, test, type BrowserContext } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { extensionIdFromKey } from '../../scripts/manifest.mjs';

const root = resolve(import.meta.dirname, '../..');
const built = join(root, 'build', 'chrome');

/** Starts Playwright's Chromium on a temporary profile with one unpacked extension loaded. */
async function launchWith(extensionDir: string): Promise<BrowserContext> {
  if (!existsSync(join(extensionDir, 'manifest.json'))) {
    throw new Error(`${extensionDir} holds no build: run "npm run build" first`);
  }
  // An empty profile path makes Playwright create a temporary profile and delete it on close.
  return chromium.launchPersistentContext('', {
    channel: 'chromium',
    args: [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`],
  });
}

/** The id Chromium gave the extension, read from its service worker's URL. */
async function extensionId(context: BrowserContext): Promise<string> {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  return new URL(worker.url()).host;
}

test('the dashboard opens and says WikiTrace 2', async () => {
  const context = await launchWith(built);
  try {
    const id = await extensionId(context);
    const page = await context.newPage();
    await page.goto(`chrome-extension://${id}/dashboard.html`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('WikiTrace 2');
    await expect(page.locator('#version')).toHaveText('2.0.0');
  } finally {
    await context.close();
  }
});

test('two builds in different folders get the same extension id, the one of the key', async () => {
  const other = mkdtempSync(join(tmpdir(), 'wikitrace-build-'));
  try {
    execFileSync(process.execPath, [join(root, 'scripts', 'build.mjs'), '--out', other]);

    const ids: string[] = [];
    for (const dir of [built, join(other, 'chrome')]) {
      const context = await launchWith(dir);
      try {
        ids.push(await extensionId(context));
      } finally {
        await context.close();
      }
    }
    // Without a key, Chromium derives the id from the folder's path and the two would differ.
    expect(ids[1]).toBe(ids[0]);

    const manifest = JSON.parse(readFileSync(join(built, 'manifest.json'), 'utf8')) as {
      key: string;
    };
    expect(ids[0]).toBe(extensionIdFromKey(manifest.key));
  } finally {
    rmSync(other, { recursive: true, force: true });
  }
});
