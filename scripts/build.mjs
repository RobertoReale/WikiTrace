// @ts-check
// Builds the extension for every browser: `node scripts/build.mjs [--out <dir>]` writes
// `<dir>/chrome/` and `<dir>/firefox/` (default `build/`).
import { build } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { BROWSERS, manifestFor } from './manifest.mjs';

const root = resolve(import.meta.dirname, '..');
const src = join(root, 'src');

const { values } = parseArgs({
  options: { out: { type: 'string', default: join(root, 'build') } },
});
const outRoot = resolve(values.out);

/**
 * @param {string} path
 * @returns {unknown}
 */
function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

const pkg = /** @type {{ version: string }} */ (readJson(join(root, 'package.json')));
const source = /** @type {Record<string, unknown>} */ (readJson(join(src, 'manifest.json')));

/** @type {Record<import('./manifest.mjs').Browser, string>} */
const targets = { chrome: 'chrome120', firefox: 'firefox142' };

for (const browser of BROWSERS) {
  const dir = join(outRoot, browser);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });

  await build({
    entryPoints: [
      { in: join(src, 'background', 'index.ts'), out: 'background' },
      { in: join(src, 'ui', 'dashboard.tsx'), out: 'dashboard' },
      // The Takeout reader runs in a worker of the dashboard, from a file of its own.
      { in: join(src, 'import', 'takeout-worker.ts'), out: 'takeout-worker' },
      // The graph worker: building, clustering and layout, never on a page's thread.
      { in: join(src, 'worker', 'graph.worker.ts'), out: 'graph-worker' },
      // The content script that reads Treccani and Il Post pages in their tabs.
      { in: join(src, 'enrich', 'tab-reader.ts'), out: 'tab-reader' },
      // The design tokens are bundled into the stylesheet by its @import.
      { in: join(src, 'ui', 'dashboard.css'), out: 'dashboard' },
    ],
    outdir: dir,
    bundle: true,
    format: 'iife',
    target: targets[browser],
    legalComments: 'none',
    logLevel: 'warning',
  });

  cpSync(join(src, 'ui', 'dashboard.html'), join(dir, 'dashboard.html'));
  cpSync(join(src, 'icons'), join(dir, 'icons'), { recursive: true });
  const manifest = manifestFor(source, browser, pkg.version);
  writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}

console.log(`Built ${BROWSERS.join(' and ')} in ${outRoot}`);
