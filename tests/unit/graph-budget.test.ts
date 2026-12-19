// The graph build's budget (PLAN.md task 4.1): the `large` preset, the archive of the budgets of
// BRIEF.md section 12, builds in under 3 s in Node. Listed in `vitest.config.ts` as timed, so it
// runs after every other unit file and measures the build, not the other workers.

import { describe, expect, it } from 'vitest';
import { buildGraph } from '../../src/graph/build';
import { GRAPH_PARAMS } from '../../src/graph/params';
import { archivePreset } from '../fixtures/archive';

const BUDGET_MS = 3000;

describe('buildGraph on the large preset', () => {
  it('builds 10,000 subjects in under 3 s, within the caps', () => {
    const { archive } = archivePreset('large');
    const started = performance.now();
    const graph = buildGraph(archive);
    const elapsed = performance.now() - started;
    console.info(`large: ${String(graph.nodes.length)} subjects, ${String(graph.edges.length)} edges in ${elapsed.toFixed(0)} ms`);
    expect(elapsed).toBeLessThan(BUDGET_MS);
    expect(graph.counts.subjects).toBe(10_000);
    expect(graph.nodes).toHaveLength(10_000);
    expect(graph.edges.length).toBeGreaterThan(0);
    expect(graph.edges.length).toBeLessThanOrEqual(GRAPH_PARAMS.maxEdges);
    for (const type of ['trail', 'link', 'about', 'shared'] as const) expect(graph.counts.edgesShown[type]).toBeGreaterThan(0);
  });
});
