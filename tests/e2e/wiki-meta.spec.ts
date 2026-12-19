// `wiki-meta` (src/enrich/wikipedia.ts) in the built extension, on the bench: the queue looks up
// the visited Wikipedia pages on the fixture's api.php, and a redirect becomes an alias of its
// target. The archive is read with the extension's own code (archive-reader.ts) in an extension
// page.

import type { BrowserContext, Page } from '@playwright/test';
import { build } from 'esbuild';
import { join } from 'node:path';
import { titleHash } from '../../src/core/hash';
import { identifyPage } from '../../src/core/keys';
import type { ArchiveReader, RecordedFacts, RecordedVisit } from './archive-reader';
import { expect, root, test } from './harness';
import type { LoggedRequest } from './server';

const CALORE = 'https://it.wikipedia.org/wiki/Calore';
const REDIRECT = 'https://it.wikipedia.org/wiki/Teoria_del_calore';

/** Two visits to one page closer than this are one (BRIEF.md section 5). */
const DUPLICATE_WINDOW = 2_000;

function key(url: string): string {
  const identity = identifyPage(url);
  if (identity === null) throw new Error(`${url} is no tracked page`);
  return identity.key;
}

interface Global {
  archiveReader: ArchiveReader;
}

async function reader(): Promise<string> {
  const bundle = await build({
    entryPoints: [join(root, 'tests', 'e2e', 'archive-reader.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    target: 'chrome120',
    logLevel: 'warning',
  });
  const code = bundle.outputFiles[0]?.text;
  if (code === undefined) throw new Error('esbuild wrote no bundle');
  return code;
}

class Archive {
  private constructor(readonly page: Page) {}

  static async open(context: BrowserContext, extensionId: string): Promise<Archive> {
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/dashboard.html`);
    await page.evaluate(await reader());
    return new Archive(page);
  }

  visits(): Promise<RecordedVisit[]> {
    return this.page.evaluate(() => (globalThis as unknown as Global).archiveReader.visits());
  }

  async pages(): Promise<[string, number][]> {
    const pages = await this.page.evaluate(() => (globalThis as unknown as Global).archiveReader.pages());
    return pages.map((page): [string, number] => [page.key, page.visitCount]).sort();
  }

  aliases(): Promise<{ alias: string; key: string }[]> {
    return this.page.evaluate(() => (globalThis as unknown as Global).archiveReader.aliases());
  }

  async facts(of: string): Promise<RecordedFacts | undefined> {
    const all = await this.page.evaluate(() => (globalThis as unknown as Global).archiveReader.facts());
    return all.find((facts) => facts.key === of);
  }
}

/** The titles a `wiki-meta` request asked about, or nothing for any other request (`wiki-links`'s included). */
function titlesAsked(request: LoggedRequest): string[] {
  const url = new URL(request.path, `https://${request.host}`);
  if (url.pathname !== '/w/api.php' || url.searchParams.get('prop') === 'links') return [];
  return (url.searchParams.get('titles') ?? '').split('|');
}

test('visiting a redirect and its target ends as one page with both visits', async ({ bench, context, extensionId }) => {
  const archive = await Archive.open(context, extensionId);
  const tab = await context.newPage();

  // The target first: once the queue has looked it up, it has facts of its own.
  await tab.goto(CALORE);
  await expect.poll(async () => (await archive.facts(key(CALORE)))?.qid, { message: 'Calore is looked up' }).toBe('Q900000002');
  const [first] = await archive.visits();
  if (first === undefined) throw new Error('the visit to Calore was not recorded');
  // Later than the duplicate window, so that the two visits stay two once they are one page's.
  await expect.poll(() => Date.now() - first.time).toBeGreaterThan(DUPLICATE_WINDOW + 500);

  // Then the redirect: live tracking records it at its own address and at the target's.
  await tab.goto(REDIRECT);
  await expect(tab).toHaveURL(CALORE);

  // The queue asks about the redirect, which becomes an alias: one page, both visits.
  await expect.poll(() => archive.pages(), { message: 'the redirect is merged into its target' }).toEqual([[key(CALORE), 2]]);
  expect(await archive.aliases()).toEqual([{ alias: key(REDIRECT), key: key(CALORE) }]);
  const visits = await archive.visits();
  expect(visits.map((visit) => visit.page)).toEqual([key(CALORE), key(CALORE)]);
  expect(visits[1]?.time).toBeGreaterThan(first.time + DUPLICATE_WINDOW);

  const facts = await archive.facts(key(CALORE));
  expect(facts).toMatchObject({ qid: 'Q900000002', rawTopics: { 'STEM.Physics': 0.803 }, status: 'partial' });
  expect(facts?.titleHashes).toContain(titleHash('it', 'Teoria del calore'));
  expect(await archive.facts(key(REDIRECT))).toBeUndefined();

  // Calore was asked about once: the merge did not queue it again.
  const asked = bench.server.requests.flatMap(titlesAsked);
  expect(asked.filter((title) => title === 'Calore')).toEqual(['Calore']);
  expect(asked.filter((title) => title === 'Teoria del calore')).toEqual(['Teoria del calore']);
  // Every request about pages went through the queue: one title list per request, none empty.
  expect(asked.every((title) => title !== '')).toBe(true);
});
