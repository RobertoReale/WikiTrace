// The invariants of PLAN.md section 2 that are rules about the code rather than behaviours, read
// from the source itself: no layout, clustering or edge building is bundled into a page
// (invariant 4), text from pages is never inserted as HTML (invariant 11), and the tests never
// touch the network or a real browser profile, and their fixtures are invented (invariant 10).
// Comments count too, so that a call cannot hide behind one; prose names an API without the
// syntax that would match. tests/unit/network.test.ts does the same for `fetch` (invariants 8, 9).

import { build } from 'esbuild';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../..');

/**
 * Bundles an entry as scripts/build.mjs does, in memory and unminified, so that function names
 * and esbuild's `// node_modules/<package>/…` markers stay readable; with `split`, as the
 * dashboard's module and the chunks it loads with `import()`. Returns every file's text, joined.
 */
async function bundled(entry: string, split = false): Promise<string> {
  const result = await build({
    entryPoints: [join(root, entry)],
    bundle: true,
    write: false,
    outdir: join(root, '.phasekit', 'invariants-bundle'),
    format: split ? 'esm' : 'iife',
    splitting: split,
    target: 'chrome120',
    logLevel: 'silent',
  });
  expect(result.outputFiles.length).toBeGreaterThan(0);
  return result.outputFiles.map((file) => file.text).join('\n');
}

/**
 * The graph's work, by what bundles it: building the subjects and their edges, clustering, the
 * layout, placing the Map's bubbles and Focus's rings, and the two libraries that cluster and lay out.
 */
const GRAPH_WORK: readonly [string, RegExp][] = [
  ['buildGraph (subjects and edges)', /\bfunction buildGraph\d*\s*\(/],
  ['clusterGraph (clustering)', /\bfunction clusterGraph\d*\s*\(/],
  // `layoutGraph` only runs `startLayout` to its end, for tests; the worker steps it itself.
  ['startLayout (layout)', /\bfunction startLayout\d*\s*\(/],
  ['mapClusters (the Map\'s placement)', /\bfunction mapClusters\d*\s*\(/],
  ['focusOn (Focus\'s placement)', /\bfunction focusOn\d*\s*\(/],
  ['graphology-layout-forceatlas2', /node_modules\/graphology-layout-forceatlas2\//],
  ['graphology-communities-louvain', /node_modules\/graphology-communities-louvain\//],
];

function graphWorkIn(code: string): string[] {
  return GRAPH_WORK.filter(([, pattern]) => pattern.test(code)).map(([name]) => name);
}

function files(dir: string, pattern = /\.(?:ts|tsx|js|mjs|cjs)$/): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path, pattern);
    return pattern.test(entry.name) ? [relative(root, join(root, path)).replaceAll('\\', '/')] : [];
  });
}

function text(file: string): string {
  return readFileSync(join(root, file), 'utf8');
}

/** The ways a string becomes markup in a page: properties, methods and Preact's escape hatch. */
const HTML_SINK = /\b(?:innerHTML|outerHTML|insertAdjacentHTML|dangerouslySetInnerHTML|createContextualFragment|srcdoc)\b|\bdocument\s*\.\s*write(?:ln)?\s*\(|\bnew\s+DOMParser\b|\bparseFromString\s*\(/;

/** A browser started by Playwright other than through the harness, or a browser of the machine. */
const BROWSER_START = /\b(?:launchPersistentContext|launchServer|connectOverCDP)\s*\(|\b(?:chromium|firefox|webkit)\s*\.\s*(?:launch|connect)\s*\(/;
const REAL_BROWSER = /executablePath|User Data|Google[\\/]+Chrome|Mozilla[\\/]+Firefox|LOCALAPPDATA|\bAPPDATA\b|channel:\s*['"`](?!chromium['"`])/;

describe('no layout, clustering or edge building on the main thread (invariant 4)', () => {
  // Bundling the dashboard with its chunks takes a few seconds on a loaded machine.
  const SLOW = 60_000;

  it('the graph worker\'s bundle holds all of the graph\'s work, so the check below sees it where it is', { timeout: SLOW }, async () => {
    expect(graphWorkIn(await bundled('src/worker/graph.worker.ts'))).toEqual(GRAPH_WORK.map(([name]) => name));
  });

  it('the dashboard, with every chunk it loads, and the popup bundle none of it: pages ask the worker', { timeout: SLOW }, async () => {
    expect(graphWorkIn(await bundled('src/ui/dashboard.tsx', true))).toEqual([]);
    expect(graphWorkIn(await bundled('src/ui/popup/popup.tsx'))).toEqual([]);
  });
});

describe('text from pages is never inserted as HTML (invariant 11)', () => {
  it('recognises every way of writing markup', () => {
    for (const sample of ['el.innerHTML = t', 'node.outerHTML=t', 'el.insertAdjacentHTML("beforeend", t)', '<div dangerouslySetInnerHTML={{ __html: t }} />', 'range.createContextualFragment(t)', 'document.write(t)', 'document .writeln (t)', 'new DOMParser()', 'parser.parseFromString(t, "text/html")', 'frame.srcdoc = t']) {
      expect(HTML_SINK.test(sample), sample).toBe(true);
    }
    for (const sample of ['element.textContent = title', 'innerText', 'writeFile(path)', 'document.title = t', 'htmlEntities']) {
      expect(HTML_SINK.test(sample), sample).toBe(false);
    }
  });

  it('no file in src/ writes markup from a string: titles reach the page through Preact as text', () => {
    const sources = files('src');
    expect(sources.length).toBeGreaterThan(50);
    expect(sources.filter((file) => HTML_SINK.test(text(file)))).toEqual([]);
  });
});

describe('the tests never touch the network or a real browser profile (invariant 10)', () => {
  // This file, whose samples are what the scan looks for, aside.
  const tests = files('tests').filter((file) => file !== 'tests/unit/invariants.test.ts');

  it('recognises a browser started apart from the harness, or the machine\'s own', () => {
    for (const sample of ['chromium.launchPersistentContext(dir, {})', 'chromium.launch()', 'firefox.launch({})', 'chromium.connectOverCDP(url)']) {
      expect(BROWSER_START.test(sample), sample).toBe(true);
    }
    for (const sample of ["channel: 'chrome'", "channel: 'msedge'", 'executablePath: x', 'C:\\Users\\me\\AppData\\Local\\Google\\Chrome\\User Data', 'process.env.LOCALAPPDATA']) {
      expect(REAL_BROWSER.test(sample), sample).toBe(true);
    }
    expect(REAL_BROWSER.test("channel: 'chromium'")).toBe(false);
    expect(BROWSER_START.test('await bench.launch(built, profile)')).toBe(false);
  });

  it("only the bench's harness starts a browser, and only Playwright's own Chromium", () => {
    expect(tests.filter((file) => BROWSER_START.test(text(file)))).toEqual(['tests/e2e/harness.ts']);
    expect(text('tests/e2e/harness.ts')).toContain("channel: 'chromium'");
    expect(tests.filter((file) => REAL_BROWSER.test(text(file)))).toEqual([]);
  });

  it('a profile a test keeps between two starts is a new folder in the temporary directory', () => {
    const assignments = tests.flatMap((file) => [...text(file).matchAll(/\b(?:const|let)\s+profile\s*=\s*([^;]+);/g)].map((match) => [file, match[1] ?? '']));
    expect(assignments.length).toBeGreaterThan(5);
    expect(assignments.filter(([, value]) => !/^mkdtempSync\(join\(tmpdir\(\), '[a-z0-9-]+'\)\)$/.test(value ?? ''))).toEqual([]);
  });

  it('every end-to-end spec runs on the bench, which fails a test that asks any host it does not play', () => {
    const specs = tests.filter((file) => file.endsWith('.spec.ts'));
    expect(specs.length).toBeGreaterThan(20);
    for (const spec of specs) {
      const source = text(spec);
      expect(source, spec).toMatch(/import \{[^}]*\btest\b[^}]*\} from '\.\/harness';/);
      // Playwright's own `test` has no bench: only its types may come from it.
      expect(/^import (?!type )[^;]*from '@playwright\/test';/m.exec(source), spec).toBeNull();
    }
  });

  it("the fixtures' Wikidata ids lie beyond the real ones, so no real item is copied", () => {
    const fixtures = files('tests/fixtures');
    const ids = fixtures.flatMap((file) => [...text(file).matchAll(/\bQ(\d+)\b/g)].map((match) => Number(match[1])));
    expect(ids.length).toBeGreaterThan(10);
    expect(ids.filter((id) => id < 900_000_000)).toEqual([]);
  });
});
