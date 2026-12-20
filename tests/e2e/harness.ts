// The offline end-to-end bench (BRIEF.md sections 3 and 15). Each test gets its own bench
// server and Playwright's Chromium on a temporary profile, with the built extension loaded and
// every host name resolved to the bench: real URLs such as https://it.wikipedia.org/wiki/Entropia
// are served locally, for tabs and for the service worker's own `fetch`, and nothing reaches the
// network. A request the bench has no fixture for fails the test when the test ends.
//
// Use `test` and `expect` from here instead of from @playwright/test.

import { chromium, expect, test as base, type BrowserContext, type Page, type Worker } from '@playwright/test';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { BenchServer } from './server';

export const root = resolve(import.meta.dirname, '../..');
export const built = join(root, 'build', 'chrome');

export class Bench {
  private readonly contexts = new Set<BrowserContext>();

  private constructor(readonly server: BenchServer) {}

  static async start(): Promise<Bench> {
    return new Bench(await BenchServer.start());
  }

  /**
   * Starts Chromium on a temporary profile with one unpacked extension loaded, sending every
   * host name to the bench and accepting its certificate. A test that must reopen the same
   * profile passes a folder of its own, and deletes it. `extraArgs` go to Chromium as well, such
   * as `--disable-webgl`.
   */
  async launch(extensionDir: string = built, profileDir = '', extraArgs: readonly string[] = []): Promise<BrowserContext> {
    if (!existsSync(join(extensionDir, 'manifest.json'))) {
      throw new Error(`${extensionDir} holds no build: run "npm run build" first`);
    }
    // An empty profile path makes Playwright create a temporary profile and delete it on close.
    const context = await chromium.launchPersistentContext(profileDir, {
      channel: 'chromium',
      args: [
        `--disable-extensions-except=${extensionDir}`,
        `--load-extension=${extensionDir}`,
        `--host-resolver-rules=MAP * 127.0.0.1:${String(this.server.port)}`,
        '--ignore-certificate-errors',
        // Otherwise Chromium on Windows looks for a proxy at http://wpad/wpad.dat.
        '--no-proxy-server',
        ...extraArgs,
      ],
    });
    this.contexts.add(context);
    context.once('close', () => this.contexts.delete(context));
    return context;
  }

  /** Closes every browser it started, then the server. */
  async close(): Promise<void> {
    for (const context of this.contexts) await context.close();
    await this.server.close();
  }
}

/** The extension's service worker, once it has started. */
export async function serviceWorkerOf(context: BrowserContext): Promise<Worker> {
  return context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
}

/** The dashboard tab the extension opens on Import when it is installed, once it has loaded. */
export async function firstRunPage(context: BrowserContext): Promise<Page> {
  const isIt = (page: Page): boolean => page.url().startsWith('chrome-extension://') && page.url().endsWith('/dashboard.html#/import');
  let found: Page | undefined;
  // Not a budget: the default 5 s ran out four times in one day on the owner's machine under load.
  await expect.poll(() => (found = context.pages().find(isIt)) !== undefined, { message: 'the first-run tab opens on Import', timeout: 30_000 }).toBe(true);
  if (found === undefined) throw new Error('no first-run tab');
  await found.waitForLoadState('domcontentloaded');
  return found;
}

interface BenchFixtures {
  /** The bench of this test. A request it has no fixture for fails the test at the end. */
  bench: Bench;
  /** Chromium with the built extension, on the bench. */
  context: BrowserContext;
  serviceWorker: Worker;
  extensionId: string;
}

export const test = base.extend<BenchFixtures>({
  // Playwright requires the first argument of a fixture to be destructured, even when empty.
  bench: async ({}, use) => {
    const bench = await Bench.start();
    try {
      await use(bench);
    } finally {
      await bench.close();
    }
    bench.server.assertClean();
  },
  context: async ({ bench }, use) => {
    const context = await bench.launch();
    // Closed, so that it cannot be taken for a tab a test opens, nor hold the archive open.
    await (await firstRunPage(context)).close();
    await use(context);
    await context.close();
  },
  serviceWorker: async ({ context }, use) => {
    await use(await serviceWorkerOf(context));
  },
  extensionId: async ({ serviceWorker }, use) => {
    await use(new URL(serviceWorker.url()).host);
  },
});

export { expect };
