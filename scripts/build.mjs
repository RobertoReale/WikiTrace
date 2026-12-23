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

// Firefox's is its manifest's strict_min_version (decision 7.2).
/** @type {Record<import('./manifest.mjs').Browser, string>} */
const targets = { chrome: 'chrome120', firefox: 'firefox153' };

for (const browser of BROWSERS) {
  const dir = join(outRoot, browser);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });

  await build({
    entryPoints: [
      { in: join(src, 'background', 'index.ts'), out: 'background' },
      // The Takeout reader runs in a worker of the dashboard, from a file of its own.
      { in: join(src, 'import', 'takeout-worker.ts'), out: 'takeout-worker' },
      // The graph worker: building, clustering and layout, never on a page's thread.
      { in: join(src, 'worker', 'graph.worker.ts'), out: 'graph-worker' },
      // The content script that reads Treccani and Il Post pages in their tabs.
      { in: join(src, 'enrich', 'tab-reader.ts'), out: 'tab-reader' },
      // The design tokens are bundled into the stylesheet by its @import.
      { in: join(src, 'ui', 'dashboard.css'), out: 'dashboard' },
      // The toolbar popup: one small classic script, so that it opens at once (PLAN.md task 6.3).
      { in: join(src, 'ui', 'popup', 'popup.tsx'), out: 'popup' },
      { in: join(src, 'ui', 'popup', 'popup.css'), out: 'popup' },
    ],
    outdir: dir,
    bundle: true,
    format: 'iife',
    target: targets[browser],
    legalComments: 'none',
    logLevel: 'warning',
  });

  // The dashboard is a module of its own, split where it imports with `import()`: the graph's
  // renderer and sigma, about 900 KB, load only when a view draws the graph (decision 5.1). The
  // service worker, the workers and the content script stay classic scripts.
  await build({
    entryPoints: [{ in: join(src, 'ui', 'dashboard.tsx'), out: 'dashboard' }],
    outdir: dir,
    bundle: true,
    format: 'esm',
    splitting: true,
    // Chrome refuses an extension with a file whose name starts with "_".
    chunkNames: 'chunks/[name]-[hash]',
    target: targets[browser],
    legalComments: 'none',
    logLevel: 'warning',
  });

  cpSync(join(src, 'ui', 'dashboard.html'), join(dir, 'dashboard.html'));
  cpSync(join(src, 'ui', 'popup', 'popup.html'), join(dir, 'popup.html'));
  cpSync(join(src, 'icons'), join(dir, 'icons'), { recursive: true });
  const manifest = manifestFor(source, browser, pkg.version);
  writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}

console.log(`Built ${BROWSERS.join(' and ')} in ${outRoot}`);
