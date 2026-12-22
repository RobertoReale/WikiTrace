// Only the listed files may call `fetch` (AGENT-RULES.md; PLAN.md section 2, invariants 8 and 9):
// every lookup then goes through the allow-list and the queue's manners, and sync only to GitHub,
// with the archive sealed (tests/unit/sync.test.ts). Comments count too, so
// that a call cannot hide behind one; prose names the function without parentheses.

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../..');
const src = join(root, 'src');

/** The files that may call `fetch`, and why. */
const ALLOWED: Record<string, string> = {
  'src/enrich/http.ts': 'enrichment, behind the allow-list',
  'src/background/sync.ts': 'sync: api.github.com, and gist.githubusercontent.com for a file the API cut short',
};

/** A call of `fetch`, under any receiver, or the global function taken by name. */
const FETCH = [/\bfetch\s*\(/, /\b(?:globalThis|self|window)\s*(?:\.\s*fetch\b|\[\s*['"`]fetch['"`]\s*\])/];

function callsFetch(text: string): boolean {
  return FETCH.some((pattern) => pattern.test(text));
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.(?:ts|tsx|js|mjs|cjs)$/.test(entry.name) ? [path] : [];
  });
}

describe('fetch', () => {
  it('is recognised however it is written', () => {
    for (const text of ['fetch(url)', 'await fetch (url, init)', 'self.fetch(url)', 'const f = globalThis.fetch', "window['fetch']", 'http.fetch(x)']) {
      expect(callsFetch(text), text).toBe(true);
    }
    for (const text of ['fetchedAt: number', 'prefetch', 'calls `fetch` once', 'refetchAll']) {
      expect(callsFetch(text), text).toBe(false);
    }
  });

  it('is called in src/ only by the listed files', () => {
    const files = sources(src).map((path) => relative(root, path).replaceAll('\\', '/'));
    expect(files.length).toBeGreaterThan(20);
    const callers = files.filter((file) => callsFetch(readFileSync(join(root, file), 'utf8')));
    expect(callers.filter((file) => !(file in ALLOWED))).toEqual([]);
    // A listed file that no longer calls it comes off the list.
    expect(callers.sort()).toEqual(Object.keys(ALLOWED).sort());
  });
});
