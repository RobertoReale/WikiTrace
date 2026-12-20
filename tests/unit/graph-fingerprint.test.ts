// The fingerprint the graph cache is filed under (PLAN.md task 4.4): the same values give the same
// fingerprint whatever the order of an object's keys, and any change to anything a build reads, to
// its filters or to a parameter gives another, so a changed archive is never opened from the cache.

import { describe, expect, it } from 'vitest';
import { GRAPH_PARAMS, LAYOUT_PARAMS } from '../../src/graph/params';
import { graphFingerprint, type GraphArchive } from '../../src/worker/cache';
import { fingerprint } from '../../src/worker/fingerprint';
import { archivePreset } from '../fixtures/archive';

describe('fingerprint', () => {
  it('is sixteen hexadecimal digits, the same for the same values', () => {
    const value = { a: [1, 'two', null, undefined, true], b: new Float64Array([1.5, 2]), c: new Map([['k', new Set([1])]]) };
    expect(fingerprint(value)).toMatch(/^[0-9a-f]{16}$/u);
    expect(fingerprint(value)).toBe(fingerprint(structuredClone(value)));
  });

  it("does not depend on the order of an object's keys", () => {
    expect(fingerprint({ a: 1, b: 'x' })).toBe(fingerprint({ b: 'x', a: 1 }));
  });

  it('tells apart values that differ in any part, or only in their type', () => {
    const variants: unknown[] = [
      { a: 1, b: 'x' },
      { a: 2, b: 'x' },
      { a: 1, b: 'y' },
      { a: 1, b: 'x', c: undefined },
      { a: 1 },
      1,
      '1',
      [1],
      [[1]],
      [1, 1],
      true,
      false,
      null,
      undefined,
      new Float64Array([1, 2]),
      new Float64Array([1, 3]),
      new Float64Array([1]),
      new BigInt64Array([1n, 2n]),
      new Uint8Array([1, 2, 3]),
      new Uint8Array([1, 2, 4]),
      new Map([['a', 1]]),
      new Map([['a', 2]]),
      new Set(['a']),
      ['a', 'b'],
      ['ab'],
      ['a', 'b', ''],
    ];
    const prints = variants.map((value) => fingerprint(value));
    expect(new Set(prints).size).toBe(variants.length);
  });

  it('hashes the bytes of a typed array that starts at any offset', () => {
    const buffer = new Uint8Array([9, 1, 2, 3, 4, 5, 6]).buffer;
    expect(fingerprint(new Uint8Array(buffer, 1, 5))).toBe(fingerprint(new Uint8Array([1, 2, 3, 4, 5])));
    expect(fingerprint(new Uint8Array(buffer, 1, 5))).not.toBe(fingerprint(new Uint8Array([1, 2, 3, 4, 6])));
  });

  it('counts 0 and -0 as one number', () => {
    expect(fingerprint(-0)).toBe(fingerprint(0));
  });
});

describe('graphFingerprint', () => {
  const { archive } = archivePreset('small');
  const graphArchive: GraphArchive = archive;
  const base = graphFingerprint(graphArchive, {});

  /** The archive with one record of `store` changed by `change`. */
  function changed<K extends keyof GraphArchive>(store: K, change: (record: GraphArchive[K][number]) => GraphArchive[K][number]): GraphArchive {
    const records = [...graphArchive[store]] as GraphArchive[K][number][];
    const first = records[0];
    if (first === undefined) throw new Error(`no record in ${store}`);
    records[0] = change(structuredClone(first));
    return { ...graphArchive, [store]: records };
  }

  it('changes with any store a build reads', () => {
    const prints = [
      changed('pages', (page) => ({ ...page, title: `${page.title}!` })),
      changed('visits', (visit) => ({ ...visit, time: visit.time + 1 })),
      changed('aliases', (alias) => ({ ...alias, key: `${alias.key}x` })),
      changed('facts', (facts) => ({ ...facts, linkHashes: Float64Array.from(facts.linkHashes, (hash, i) => (i === 0 ? hash + 1 : hash)) })),
      { ...graphArchive, overrides: [...graphArchive.overrides, { key: 'wiki-it:Roma', topic: 'history' as const }] },
      { ...graphArchive, visits: graphArchive.visits.slice(1) },
    ].map((other) => graphFingerprint(other, {}));
    for (const print of prints) expect(print).not.toBe(base);
    expect(new Set(prints).size).toBe(prints.length);
  });

  it('changes with the filters and the parameters, not with the order of a filter list', () => {
    expect(graphFingerprint(graphArchive, { from: 1 })).not.toBe(base);
    expect(graphFingerprint(graphArchive, { to: 1 })).not.toBe(base);
    expect(graphFingerprint(graphArchive, { sites: ['wikipedia'] })).not.toBe(base);
    expect(graphFingerprint(graphArchive, { edgeTypes: ['trail', 'link'] })).toBe(graphFingerprint(graphArchive, { edgeTypes: ['link', 'trail', 'link'] }));
    expect(graphFingerprint(graphArchive, { edgeTypes: ['trail'] })).not.toBe(base);
    expect(graphFingerprint(graphArchive, {}, { ...GRAPH_PARAMS, pruneKeep: 7 })).not.toBe(base);
    expect(graphFingerprint(graphArchive, {}, GRAPH_PARAMS, { ...LAYOUT_PARAMS, iterations: 201 })).not.toBe(base);
    expect(graphFingerprint(structuredClone(graphArchive), {})).toBe(base);
  });
});
