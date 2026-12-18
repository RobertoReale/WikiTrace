import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extensionIdFromKey } from '../../scripts/manifest.mjs';
import { built, expect, root, serviceWorkerOf, test } from './harness';

test('the dashboard opens and says WikiTrace 2', async ({ context, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('WikiTrace 2');
  await expect(page.locator('#version')).toHaveText('2.0.0');
});

test('two builds in different folders get the same extension id, the one of the key', async ({ bench }) => {
  const other = mkdtempSync(join(tmpdir(), 'wikitrace-build-'));
  try {
    execFileSync(process.execPath, [join(root, 'scripts', 'build.mjs'), '--out', other]);

    const ids: string[] = [];
    for (const dir of [built, join(other, 'chrome')]) {
      const context = await bench.launch(dir);
      try {
        ids.push(new URL((await serviceWorkerOf(context)).url()).host);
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
