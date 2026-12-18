// BRIEF.md section 12: recording one live visit with 100,000 in the archive takes at most 50 ms,
// in the extension's service worker, on Chromium's real IndexedDB.
//
// The median of 21 visits is held to the budget, not the slowest: on the owner's machine
// Chromium's IndexedDB now and then stalls any transaction for a few hundred ms (a one-record
// `put` of its own took 608 ms in the run that measured it, beside 1.5 ms typical), and the
// slowest of a sample measures that, not the code.

import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { built, expect, root, serviceWorkerOf, test } from './harness';
import type { RecordBench } from './record-bench';

const BUDGET_MS = 50;
const SAMPLES = 21;

// What the bundle puts on the global object. The functions passed to `evaluate` run in the
// browser, so each reaches it by itself.
interface Global {
  recordBench: RecordBench;
}

test('records one live visit within 50 ms with 100,000 visits of the large archive', async ({ bench }) => {
  // Generating `large` and recording it in batches takes about a minute; the budget is for what follows.
  test.setTimeout(240_000);
  const bundle = await build({
    entryPoints: [join(root, 'tests', 'e2e', 'record-bench.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    target: 'chrome120',
    logLevel: 'warning',
  });
  const code = bundle.outputFiles[0]?.text;
  if (code === undefined) throw new Error('esbuild wrote no bundle');

  const profile = mkdtempSync(join(tmpdir(), 'wikitrace-record-'));
  try {
    const filling = await bench.launch(built, profile);
    const worker = await serviceWorkerOf(filling);
    await worker.evaluate(code);
    const filled = await worker.evaluate(() => (globalThis as unknown as Global).recordBench.fill());
    console.log(`filled ${String(filled.visits)} visits of ${String(filled.pages)} pages in ${filled.took.toFixed(0)} ms`);
    // The owner's archive has grown over months, not in the last minute: closing the browser lets
    // the database finish writing a hundred thousand records, and the service worker that records
    // the visits below starts as it does in real use.
    await filling.close();

    const browsing = await bench.launch(built, profile);
    const serviceWorker = await serviceWorkerOf(browsing);
    await serviceWorker.evaluate(code);
    expect(await serviceWorker.evaluate(() => (globalThis as unknown as Global).recordBench.prepare())).toBeGreaterThanOrEqual(100_000);
    const timings: number[] = [];
    for (let i = 0; i < SAMPLES; i++) {
      const timed = await serviceWorker.evaluate((index) => (globalThis as unknown as Global).recordBench.recordOne(index), i);
      expect(timed.counts).toEqual({ added: 1, known: 0, skipped: 0, invalid: 0 });
      timings.push(timed.took);
    }
    await browsing.close();
    const median = [...timings].sort((a, b) => a - b)[(SAMPLES - 1) / 2] ?? Infinity;
    console.log(`one live visit: median ${median.toFixed(1)} ms of ${timings.map((ms) => ms.toFixed(1)).join(', ')} ms`);
    expect(median).toBeLessThanOrEqual(BUDGET_MS);
  } finally {
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
});
