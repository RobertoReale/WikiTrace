// @ts-check
// Measures the Takeout reader's memory on a large file (PLAN.md task 2.5): run once by hand, the
// result is in docs/decisions.md; not one of the gates.
//
//   node scripts/takeout-memory.mjs [--size <MB>]
//
// Writes an invented Takeout history of the given size (default 200 MB) under
// `.phasekit/takeout-memory/` (git-ignored), then reads it in a fresh Node process with the same
// reader the worker runs, keeping the entries of the tracked sites as the worker does, and prints
// the peak of the JavaScript heap sampled after every chunk.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, openAsBlob, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const root = resolve(import.meta.dirname, '..');
const dir = join(root, '.phasekit', 'takeout-memory');
const MB = 1024 * 1024;

const { values } = parseArgs({
  options: { size: { type: 'string', default: '200' }, measure: { type: 'string' } },
});

/** Invented addresses and titles: a fifth Wikipedia, a little Treccani and Il Post, the rest elsewhere. */
const WORDS = ['entropia', 'calore', 'città', 'perché', 'Città_del_Vaticano', 'Ελλάδα', '東京', 'ricetta', 'storia', 'mare'];

/**
 * @param {number} i
 * @returns {{ url: string, title: string }}
 */
function page(i) {
  const word = WORDS[i % WORDS.length] ?? 'pagina';
  const n = String(i % 50_000);
  const kind = i % 100;
  if (kind < 20) {
    const lang = kind < 12 ? 'it' : 'en';
    const section = kind % 7 === 0 ? '#Storia' : '';
    return { url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(`${word}_${n}`)}${section}`, title: `${word} ${n} - Wikipedia` };
  }
  if (kind < 23) return { url: `https://www.treccani.it/enciclopedia/${word}-${n}/`, title: `${word} ${n} | Treccani` };
  if (kind < 26) return { url: `https://www.ilpost.it/2019/03/30/${word}-${n}/`, title: `${word} ${n} - Il Post` };
  return { url: `https://www.example${String(kind)}.com/articoli/${word}/${n}?ref=feed&utm_source=prova`, title: `Articolo «${word}» numero ${n} — Esempio` };
}

async function generate(/** @type {string} */ path, /** @type {number} */ bytes) {
  mkdirSync(dir, { recursive: true });
  const out = createWriteStream(path);
  const write = (/** @type {string} */ text) =>
    new Promise((done) => {
      if (out.write(text)) done(undefined);
      else out.once('drain', () => { done(undefined); });
    });
  await write('{\n    "Browser History": [\n');
  let written = 0;
  let i = 0;
  const start = Date.UTC(2012, 0, 1) * 1000;
  while (written < bytes) {
    const { url, title } = page(i);
    const entry = {
      favicon_url: `${new URL(url).origin}/favicon.ico`,
      page_transition: i % 9 === 0 ? 'TYPED' : i % 31 === 0 ? 'RELOAD' : 'LINK',
      title,
      url,
      client_id: 'aW52ZW50YXRvIHBlciBpbCB0ZXN0',
      time_usec: start + i * 37_000_000,
    };
    const text = `${i === 0 ? '' : ',\n'}        ${JSON.stringify(entry)}`;
    await write(text);
    written += Buffer.byteLength(text);
    i++;
  }
  await write('\n    ]\n}\n');
  await new Promise((done) => out.end(done));
  return i;
}

async function measure(/** @type {string} */ path) {
  const bundle = join(dir, 'reader.mjs');
  await build({
    entryPoints: [join(root, 'src', 'import', 'takeout-reader.ts')],
    outfile: bundle,
    bundle: true,
    format: 'esm',
    platform: 'node',
    logLevel: 'warning',
  });
  /** @type {unknown} */
  const loaded = await import(pathToFileURL(bundle).href);
  const reader = /** @type {typeof import('../src/import/takeout-reader')} */ (loaded);
  const base = process.memoryUsage().heapUsed;
  let peak = base;
  let chunks = 0;
  const started = Date.now();
  const blob = await openAsBlob(path);
  const file = await reader.readTakeoutFile(/** @type {ReadableStream<Uint8Array>} */ (blob.stream()), {
    onProgress: () => {
      chunks++;
      peak = Math.max(peak, process.memoryUsage().heapUsed);
    },
  });
  peak = Math.max(peak, process.memoryUsage().heapUsed);
  const seconds = (Date.now() - started) / 1000;
  console.log(`file: ${(blob.size / MB).toFixed(1)} MB, read in ${seconds.toFixed(1)} s, ${String(chunks)} chunks`);
  console.log(`entries: ${String(file.read.entries)}, read: ${String(file.read.read)}, broken: ${String(file.read.broken)}, tracked kept: ${String(file.visits.length)}, other sites: ${String(file.other)}`);
  console.log(`heap before reading: ${(base / MB).toFixed(1)} MB; peak while reading: ${(peak / MB).toFixed(1)} MB`);
}

if (values.measure !== undefined) {
  await measure(values.measure);
} else {
  const size = Number(values.size) * MB;
  const path = join(dir, `takeout-${values.size}MB.json`);
  if (!existsSync(path) || statSync(path).size < size) {
    const entries = await generate(path, size);
    console.log(`generated ${path}: ${String(entries)} entries`);
  }
  // A fresh process, so the generator's garbage is not counted.
  execFileSync(process.execPath, [import.meta.filename, '--measure', path], { stdio: 'inherit' });
}
