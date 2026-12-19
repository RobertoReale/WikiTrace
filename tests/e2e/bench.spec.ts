import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { expect, root, test } from './harness';

test('a Wikipedia page, a link followed from it and api.php fetched by the service worker are all served by the bench', async ({
  bench,
  context,
  serviceWorker,
}) => {
  const local = { ipAddress: '127.0.0.1', port: bench.server.port };
  const page = await context.newPage();
  const first = await page.goto('https://it.wikipedia.org/wiki/Entropia');
  expect(first?.status()).toBe(200);
  expect(await first?.serverAddr()).toEqual(local);
  await expect(page.locator('#firstHeading')).toHaveText('Entropia');

  const [followed] = await Promise.all([
    page.waitForResponse('https://it.wikipedia.org/wiki/Calore'),
    page.locator('#mw-content-text a[title="Calore"]').click(),
  ]);
  expect(await followed.serverAddr()).toEqual(local);
  await expect(page).toHaveURL('https://it.wikipedia.org/wiki/Calore');
  await expect(page.locator('#firstHeading')).toHaveText('Calore');

  const api =
    'https://it.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&origin=*' +
    '&prop=pageprops&titles=Entropia|Calore';
  const reply = await serviceWorker.evaluate(async (url) => {
    const response = await fetch(url);
    return { status: response.status, body: (await response.json()) as unknown };
  }, api);
  expect(reply).toEqual({
    status: 200,
    body: {
      batchcomplete: true,
      query: {
        pages: [
          { pageid: 2001, ns: 0, title: 'Entropia', pageprops: { wikibase_item: 'Q900000001' } },
          {
            pageid: 2002,
            ns: 0,
            title: 'Calore',
            pageprops: { page_image_free: 'Ferro_di_prova_arroventato.jpg', wikibase_item: 'Q900000002' },
          },
        ],
      },
    },
  });

  // Exactly these three requests reached the bench, in this order, and the last was the
  // extension's own fetch. With its host permission (src/manifest.json) Chrome sends that as from
  // no site, with no Origin and no Referer, where a page's request names the page.
  expect(bench.server.requests.map(({ method, host, path, status }) => [method, host, path, status])).toEqual([
    ['GET', 'it.wikipedia.org', '/wiki/Entropia', 200],
    ['GET', 'it.wikipedia.org', '/wiki/Calore', 200],
    ['GET', 'it.wikipedia.org', new URL(api).pathname + new URL(api).search, 200],
  ]);
  const fromWorker = bench.server.requests[2]?.headers;
  expect(fromWorker).toMatchObject({ 'sec-fetch-site': 'none', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' });
  expect(fromWorker?.origin).toBeUndefined();
  expect(fromWorker?.referer).toBeUndefined();
  expect(bench.server.requests[1]?.headers.referer).toBe('https://it.wikipedia.org/wiki/Entropia');
  expect(bench.server.violations).toEqual([]);
});

interface ReportSuite {
  suites?: ReportSuite[];
  specs: { title: string; tests: { results: { status: string; errors: { message?: string }[] }[] }[] }[];
}

/** Every result in a Playwright JSON report, with its test's title. */
function results(suites: ReportSuite[]): { title: string; status: string; message: string }[] {
  return suites.flatMap((suite) => [
    ...suite.specs.flatMap((spec) =>
      spec.tests.flatMap((t) =>
        t.results.map((result) => ({
          title: spec.title,
          status: result.status,
          message: result.errors.map((error) => error.message ?? '').join('\n'),
        })),
      ),
    ),
    ...results(suite.suites ?? []),
  ]);
}

/** Runs Playwright in a child process and resolves with its standard output. */
function runPlaywright(args: string[]): Promise<string> {
  // The child must not believe it is one of this run's workers. NO_COLOR goes too: with the
  // FORCE_COLOR set below, Node would warn that it is ignored.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(TEST_|PW_|PLAYWRIGHT_(?!BROWSERS_PATH)|NODE_OPTIONS$|NO_COLOR$)/.test(name),
    ),
  );
  const child = spawn(process.execPath, [join(root, 'node_modules', '@playwright', 'test', 'cli.js'), ...args], {
    cwd: root,
    env: { ...env, FORCE_COLOR: '0' },
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
  child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', () => {
      if (stdout.trim() === '') reject(new Error(`the child Playwright printed no report:\n${stderr}`));
      else resolve(stdout);
    });
  });
}

test('a request to a host the bench does not serve fails the test that made it', async () => {
  const stdout = await runPlaywright([
    'test',
    '--config',
    join(root, 'tests', 'e2e', 'probe', 'playwright.config.ts'),
    '--reporter',
    'json',
    'unlisted-host',
  ]);
  const report = JSON.parse(stdout) as { suites: ReportSuite[] };
  const [only, ...others] = results(report.suites);
  expect(others).toEqual([]);
  expect(only?.title).toBe('opens a page on a host the bench does not serve');
  expect(only?.status).toBe('failed');
  expect(only?.message).toContain('GET https://unlisted.example/: no fixture site for this host');
});
