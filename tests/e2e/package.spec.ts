// `npm run package` (scripts/package.mjs): the zips for the stores, and the Chrome one, unzipped,
// starts as an extension and opens its dashboard. The zips are made from build/, which the e2e
// gate has already built, into a temporary folder.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { extensionIdFromKey } from '../../scripts/manifest.mjs';
import { built, expect, root, serviceWorkerOf, test } from './harness';

/**
 * The files of a zip, by name, read from its central directory: enough for the zips
 * scripts/package.mjs writes (no Zip64, deflated or stored).
 */
function readZip(zip: Buffer): Map<string, Buffer> {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error('not a zip: no end of central directory');
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  const files = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error(`no central directory entry at ${String(at)}`);
    const method = zip.readUInt16LE(at + 10);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const skip = nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    const local = zip.readUInt32LE(at + 42);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const body = zip.subarray(start, start + size);
    files.set(name, method === 8 ? inflateRawSync(body) : Buffer.from(body));
    at += 46 + skip;
  }
  return files;
}

/** Every file under `dir`, by its path with forward slashes. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1).replaceAll('\\', '/'))
    .sort();
}

test('npm run package writes a zip per browser, and the Chrome one, without its key, starts and opens the dashboard', async ({ bench }) => {
  // Not a budget: the browser's first start alone took 36 to 50 s on the owner's loaded machine.
  test.setTimeout(120_000);
  const out = mkdtempSync(join(tmpdir(), 'wikitrace-package-'));
  try {
    const pack = (): void => {
      execFileSync(process.execPath, [join(root, 'scripts', 'package.mjs'), '--from', dirname(built), '--out', out]);
    };
    pack();
    const version = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }).version;
    const names = readdirSync(out).sort();
    expect(names).toEqual([`wikitrace-chrome-${version}.zip`, `wikitrace-firefox-${version}.zip`]);

    // The same build gives the same zips, byte for byte.
    const first = names.map((name) => readFileSync(join(out, name)).toString('base64'));
    pack();
    expect(names.map((name) => readFileSync(join(out, name)).toString('base64'))).toEqual(first);

    // Each zip holds its build: every file, the same bytes, the manifest aside.
    const chrome = readZip(readFileSync(join(out, `wikitrace-chrome-${version}.zip`)));
    const firefox = readZip(readFileSync(join(out, `wikitrace-firefox-${version}.zip`)));
    for (const [browser, files] of [['chrome', chrome], ['firefox', firefox]] as const) {
      const dir = join(dirname(built), browser);
      expect([...files.keys()].sort()).toEqual(filesUnder(dir));
      for (const [name, data] of files) {
        if (name !== 'manifest.json') expect(data.equals(readFileSync(join(dir, name))), name).toBe(true);
      }
    }
    const builtChrome = JSON.parse(readFileSync(join(built, 'manifest.json'), 'utf8')) as Record<string, unknown>;
    const zippedChrome = JSON.parse(chrome.get('manifest.json')?.toString('utf8') ?? '{}') as Record<string, unknown>;
    expect(builtChrome).toHaveProperty('key');
    expect(zippedChrome).toEqual({ ...builtChrome, key: undefined });
    expect(zippedChrome).not.toHaveProperty('key');
    const zippedFirefox = JSON.parse(firefox.get('manifest.json')?.toString('utf8') ?? '{}') as Record<string, unknown>;
    expect(zippedFirefox).toEqual(JSON.parse(readFileSync(join(dirname(built), 'firefox', 'manifest.json'), 'utf8')));

    // The smoke test, on the Chrome zip unzipped: without a key, Chromium gives it another id.
    const unzipped = join(out, 'chrome');
    for (const [name, data] of chrome) {
      mkdirSync(dirname(join(unzipped, name)), { recursive: true });
      writeFileSync(join(unzipped, name), data);
    }
    const context = await bench.launch(unzipped);
    try {
      const id = new URL((await serviceWorkerOf(context)).url()).host;
      expect(id).not.toBe(extensionIdFromKey(builtChrome['key'] as string));
      const page = await context.newPage();
      await page.goto(`chrome-extension://${id}/dashboard.html`);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('WikiTrace 2');
      await expect(page.locator('#version')).toHaveText(version);
    } finally {
      await context.close();
    }
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
