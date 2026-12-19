// `concept` (src/enrich/concepts.ts) in the built extension, on the bench: one invented subject
// read on Wikipedia in two languages and on Treccani ends as one `qid` on all three pages, the
// Wikipedia ones through `wiki-meta`, the Treccani entry through its headword matched on
// it.wikipedia (BRIEF.md section 8, "Concept matching"). The archive is read with the extension's
// own code (archive-reader.ts) in an extension page.

import { build } from 'esbuild';
import { join } from 'node:path';
import { identifyPage } from '../../src/core/keys';
import type { ArchiveReader, RecordedFacts } from './archive-reader';
import { expect, root, test } from './harness';
import type { LoggedRequest } from './server';

const IT = 'https://it.wikipedia.org/wiki/Entropia';
const EN = 'https://en.wikipedia.org/wiki/Entropy';
const TRECCANI = 'https://www.treccani.it/enciclopedia/entropia/';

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

/** The titles a `concept` request asked about; nothing for any other request. */
function conceptTitles(request: LoggedRequest): string[] {
  const url = new URL(request.path, `https://${request.host}`);
  if (request.host !== 'it.wikipedia.org' || url.pathname !== '/w/api.php' || url.searchParams.get('prop') !== 'pageprops') return [];
  return (url.searchParams.get('titles') ?? '').split('|');
}

test('Wikipedia in two languages and the Treccani entry of one subject share one qid', async ({ bench, context, extensionId }) => {
  const archive = await context.newPage();
  await archive.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await archive.evaluate(await reader());
  const facts = async (of: string): Promise<RecordedFacts | undefined> => {
    const all = await archive.evaluate(() => (globalThis as unknown as Global).archiveReader.facts());
    return all.find((record) => record.key === of);
  };

  const tab = await context.newPage();
  for (const url of [IT, EN, TRECCANI]) await tab.goto(url);

  const qids = async (): Promise<(string | undefined)[]> => Promise.all([IT, EN, TRECCANI].map(async (url) => (await facts(key(url)))?.qid));
  // The queue spaces the calls to each host by a second, and waits for the visits to settle.
  await expect.poll(qids, { message: 'the three pages are looked up', timeout: 30_000 }).toEqual(['Q900000001', 'Q900000001', 'Q900000001']);

  // The two Wikipedia pages are different pages, of different languages: they meet only as one subject.
  expect(key(IT)).not.toBe(key(EN));
  // The entry was matched by its headword, `entropia`, its spellings asked in one call.
  const calls = bench.server.requests.map(conceptTitles).filter((titles) => titles.length > 0);
  expect(calls).toContainEqual(['entropia', 'Entropia']);
  expect((await facts(key(TRECCANI)))?.title).toBe('entropia');
});
