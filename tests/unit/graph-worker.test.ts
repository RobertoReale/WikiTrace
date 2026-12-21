// The graph worker's work (PLAN.md task 4.4), run in Node on fake-indexeddb: it reads the archive
// itself, reports its stages, sends the graph and then positions as transferred arrays, opens an
// unchanged archive from the cache in `derived`, builds again when anything a build reads
// changes, stops a cancelled or superseded build, and reports a failure without dying.

import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Archive } from '../../src/core/types';
import { openArchive, read, write, type ArchiveDb } from '../../src/db/index';
import { EDGE_TYPES, buildGraph } from '../../src/graph/build';
import { clusterGraph } from '../../src/graph/clusters';
import { focusOn } from '../../src/graph/focus';
import { layoutGraph } from '../../src/graph/layout';
import { mapClusters } from '../../src/graph/map';
import { LAYOUT_PARAMS } from '../../src/graph/params';
import { CACHE_FORMAT, CACHE_NAME, graphFingerprint, readArchive, type CachedGraph } from '../../src/worker/cache';
import type { FromGraphWorker, GraphMessage, PositionsMessage } from '../../src/worker/protocol';
import { GraphRunner } from '../../src/worker/runner';
import { archivePreset } from '../fixtures/archive';

// A whole layout of `small` with every other file running takes a few seconds.
const SLOW = 120_000;

let counter = 0;
const opened: ArchiveDb[] = [];

afterEach(() => {
  for (const db of opened.splice(0)) db.close();
});

/** A database of its own holding `archive`, as the extension stores it. */
async function archiveDb(archive: Archive): Promise<ArchiveDb> {
  const db = await openArchive({ name: `graph-worker-${String(++counter)}` });
  opened.push(db);
  await write(db, ['pages', 'visits', 'aliases', 'facts', 'overrides'], async (tx) => {
    await Promise.all([
      ...archive.pages.map((record) => tx.objectStore('pages').put(record)),
      ...archive.visits.map((record) => tx.objectStore('visits').put(record)),
      ...archive.aliases.map((record) => tx.objectStore('aliases').put(record)),
      ...archive.facts.map((record) => tx.objectStore('facts').put(record)),
      ...archive.overrides.map((record) => tx.objectStore('overrides').put(record)),
    ]);
  });
  return db;
}

interface Sent {
  message: FromGraphWorker;
  transfer: Transferable[];
}

/** A runner on `db` that keeps what it sends; `onSend` sees each message as it goes. */
function runnerOn(db: ArchiveDb, onSend?: (message: FromGraphWorker, runner: GraphRunner) => void) {
  const sent: Sent[] = [];
  let clock = 0;
  const runner: GraphRunner = new GraphRunner({
    post: (message, transfer = []) => {
      sent.push({ message, transfer });
      onSend?.(message, runner);
    },
    open: () => Promise.resolve(db),
    // Every reading of the clock is 100 ms later: positions go out every few steps.
    now: () => (clock += 100),
  });
  const of = (id: number) => sent.filter((item) => item.message.id === id);
  const types = (id: number) => of(id).map((item) => (item.message.type === 'progress' ? `progress:${item.message.stage}` : item.message.type));
  const graphOf = (id: number) => of(id).find((item): item is Sent & { message: GraphMessage } => item.message.type === 'graph')?.message;
  const positionsOf = (id: number) => of(id).filter((item): item is Sent & { message: PositionsMessage } => item.message.type === 'positions');
  return { runner, sent, of, types, graphOf, positionsOf };
}

async function cachedRecord(db: ArchiveDb): Promise<CachedGraph | undefined> {
  const record = await read(db, ['derived'], (tx) => tx.objectStore('derived').get(CACHE_NAME));
  return record?.value as CachedGraph | undefined;
}

describe('the graph worker', () => {
  it('builds, clusters and lays out the archive it reads, reporting each stage, then positions as transferred arrays', { timeout: SLOW }, async () => {
    const { archive } = archivePreset('small');
    const db = await archiveDb(archive);
    const { runner, types, graphOf, positionsOf, of } = runnerOn(db);

    runner.receive({ type: 'build', id: 1, filters: {} });
    await runner.idle();

    const sequence = types(1);
    expect(sequence.slice(0, 5)).toEqual(['progress:reading', 'progress:building', 'progress:clustering', 'progress:placing', 'graph']);
    expect(sequence.at(-1)).toBe('done');
    expect(sequence.slice(5, -1).every((type) => type === 'positions')).toBe(true);

    // The same graph as the pure functions give, packed.
    const build = buildGraph(archive);
    const clustering = clusterGraph(build, archive);
    const graph = graphOf(1);
    expect(graph?.cached).toBe(false);
    const view = graph?.graph;
    if (!view) throw new Error('no graph');
    expect(view.nodes.map((node) => node.id)).toEqual(build.nodes.map((node) => node.id));
    expect(view.nodes.map((node) => view.clusters[node.cluster]?.id)).toEqual(build.nodes.map((node) => clustering.clusterOf.get(node.id)));
    expect(view.nodes.map((node) => node.topic)).toEqual(build.nodes.map((node) => clustering.nodeTopics.get(node.id)?.topic));
    expect(view.clusters.map((cluster) => cluster.size)).toEqual(clustering.clusters.map((cluster) => cluster.members.length));
    expect(view.edges.source).toBeInstanceOf(Uint32Array);
    expect(view.edges.source).toHaveLength(build.edges.length);
    build.edges.forEach((edge, i) => {
      expect(view.nodes[view.edges.source[i] ?? -1]?.id).toBe(edge.source);
      expect(view.nodes[view.edges.target[i] ?? -1]?.id).toBe(edge.target);
      expect(EDGE_TYPES[view.edges.type[i] ?? -1]).toBe(edge.type);
      expect(view.edges.weight[i]).toBeCloseTo(edge.weight, 5);
    });
    expect(view.counts).toEqual(build.counts);
    // The edges' arrays are transferred, not copied.
    const graphTransfer = of(1).find((item) => item.message.type === 'graph')?.transfer ?? [];
    expect(graphTransfer).toEqual([view.edges.source.buffer, view.edges.target.buffer, view.edges.type.buffer, view.edges.weight.buffer]);

    // The first placement at once, progress in between, the finished layout last.
    const positions = positionsOf(1);
    expect(positions.length).toBeGreaterThan(2);
    const first = positions[0]?.message;
    const last = positions.at(-1)?.message;
    expect(first?.completed).toBe(0);
    expect(first?.final).toBe(false);
    expect(first?.xy).toHaveLength(2 * build.nodes.length);
    expect(positions.slice(0, -1).every((item) => !item.message.final)).toBe(true);
    expect(last?.final).toBe(true);
    expect(last?.completed).toBe(LAYOUT_PARAMS.iterations);
    expect(last?.total).toBe(LAYOUT_PARAMS.iterations);
    expect(last?.xy).toEqual(layoutGraph(build, clustering.clusters));
    for (const item of positions) expect(item.transfer).toEqual([item.message.xy.buffer]);
    const completed = positions.map((item) => item.message.completed);
    expect(completed).toEqual([...completed].sort((a, b) => a - b));

    // And the build is cached under its fingerprint.
    const cached = await cachedRecord(db);
    expect(cached?.format).toBe(CACHE_FORMAT);
    // Of the archive as the database holds it: in key order, visits with their ids.
    expect(cached?.fingerprint).toBe(graphFingerprint((await readArchive(db)).archive, {}));
    expect(cached?.positions).toEqual(last?.xy);
  });

  it('opens an unchanged archive from the cache: no build, the same graph and the same positions', { timeout: SLOW }, async () => {
    const { archive } = archivePreset('small');
    const db = await archiveDb(archive);
    const { runner, types, graphOf, positionsOf } = runnerOn(db);

    runner.receive({ type: 'build', id: 1, filters: {} });
    await runner.idle();
    runner.receive({ type: 'build', id: 2, filters: {} });
    await runner.idle();

    expect(types(2)).toEqual(['progress:reading', 'graph', 'positions', 'done']);
    expect(graphOf(2)?.cached).toBe(true);
    expect(graphOf(2)?.graph).toEqual(graphOf(1)?.graph);
    const final = positionsOf(2)[0]?.message;
    expect(final?.final).toBe(true);
    expect(final?.xy).toEqual(positionsOf(1).at(-1)?.message.xy);
  });

  it('places the clusters as the Map\'s bubbles only when asked, built or cached', { timeout: SLOW }, async () => {
    const { archive } = archivePreset('small');
    const db = await archiveDb(archive);
    const { runner, graphOf } = runnerOn(db);

    runner.receive({ type: 'build', id: 1, filters: {}, map: true });
    await runner.idle();
    runner.receive({ type: 'build', id: 2, filters: {} });
    await runner.idle();
    runner.receive({ type: 'build', id: 3, filters: {}, map: true });
    await runner.idle();

    const build = buildGraph(archive);
    const expected = mapClusters(build, clusterGraph(build, archive));
    expect(graphOf(1)?.graph.map).toEqual(expected);
    expect(graphOf(2)?.cached).toBe(true);
    expect(graphOf(2)?.graph.map).toBeUndefined();
    expect(graphOf(3)?.cached).toBe(true);
    expect(graphOf(3)?.graph.map).toEqual(expected);
    // The Map's view carries the clusters and their counts, not the subjects and edges it does not draw.
    for (const id of [1, 3]) {
      const view = graphOf(id)?.graph;
      expect(view?.nodes).toEqual([]);
      expect(view?.edges.source).toHaveLength(0);
      expect(view?.clusters).toEqual(graphOf(2)?.graph.clusters);
      expect(view?.counts).toEqual(graphOf(2)?.graph.counts);
    }
    expect(graphOf(2)?.graph.nodes.length).toBe(build.nodes.length);
  });

  it('builds again when anything a build reads changes, starting from the cached clusters and positions', { timeout: SLOW }, async () => {
    const { archive } = archivePreset('small');
    const db = await archiveDb(archive);
    const { runner, graphOf, positionsOf, types } = runnerOn(db);
    runner.receive({ type: 'build', id: 1, filters: {} });
    await runner.idle();
    const firstClusters = graphOf(1)?.graph.clusters.map((cluster) => cluster.id);
    const firstPrint = (await cachedRecord(db))?.fingerprint;

    // A new visit to a page already in the archive.
    const page = archive.pages[0];
    if (!page) throw new Error('no page');
    await write(db, ['visits'], (tx) => tx.objectStore('visits').put({ page: page.key, time: Date.UTC(2026, 11, 1), how: 'link', source: 'live' }));
    runner.receive({ type: 'build', id: 2, filters: {} });
    await runner.idle();
    expect(types(2)).toContain('progress:building');
    expect(graphOf(2)?.cached).toBe(false);
    expect((await cachedRecord(db))?.fingerprint).not.toBe(firstPrint);
    // A refinement of the saved layout, not a layout from scratch, and the clusters keep their ids.
    expect(positionsOf(2).at(-1)?.message.total).toBeLessThan(LAYOUT_PARAMS.iterations);
    expect(graphOf(2)?.graph.clusters.map((cluster) => cluster.id)).toEqual(firstClusters);

    // The owner's override of a topic.
    await write(db, ['overrides'], (tx) => tx.objectStore('overrides').put({ key: page.key, topic: 'history' }));
    runner.receive({ type: 'build', id: 3, filters: {} });
    await runner.idle();
    expect(graphOf(3)?.cached).toBe(false);

    // Facts that enrichment wrote again.
    const facts = archive.facts.find((item) => item.linkHashes.length > 0);
    if (!facts) throw new Error('no facts with links');
    await write(db, ['facts'], (tx) => tx.objectStore('facts').put({ ...facts, linkHashes: facts.linkHashes.slice(1) }));
    runner.receive({ type: 'build', id: 4, filters: {} });
    await runner.idle();
    expect(graphOf(4)?.cached).toBe(false);

    // Other filters are another build; the same filters written in another order are not.
    runner.receive({ type: 'build', id: 5, filters: { edgeTypes: ['link', 'trail'] } });
    await runner.idle();
    expect(graphOf(5)?.cached).toBe(false);
    runner.receive({ type: 'build', id: 6, filters: { edgeTypes: ['trail', 'link'] } });
    await runner.idle();
    expect(graphOf(6)?.cached).toBe(true);
  });

  it('stops a cancelled build at its next checkpoint, answers cancelled and caches nothing', { timeout: SLOW }, async () => {
    const { archive } = archivePreset('small');
    const db = await archiveDb(archive);
    const { runner, types } = runnerOn(db, (message, self) => {
      if (message.type === 'positions' && message.id === 1 && message.completed > 0) self.receive({ type: 'cancel', id: 1 });
    });
    runner.receive({ type: 'build', id: 1, filters: {} });
    await runner.idle();

    const sequence = types(1);
    expect(sequence.at(-1)).toBe('cancelled');
    expect(sequence).not.toContain('done');
    // The cancel arrived with the first report after the placement; one more step at most was made.
    expect(sequence.filter((type) => type === 'positions')).toHaveLength(2);
    expect(await cachedRecord(db)).toBeUndefined();
  });

  it('lets the newest request win: an earlier build stops before it builds anything', { timeout: SLOW }, async () => {
    const { archive } = archivePreset('small');
    const db = await archiveDb(archive);
    const { runner, types } = runnerOn(db);
    runner.receive({ type: 'build', id: 1, filters: {} });
    runner.receive({ type: 'build', id: 2, filters: { edgeTypes: ['trail'] } });
    runner.receive({ type: 'build', id: 3, filters: {} });
    await runner.idle();

    expect(types(1)).toEqual(['cancelled']);
    expect(types(2)).toEqual(['cancelled']);
    expect(types(3).at(-1)).toBe('done');
  });

  it('answers a cancel of a build that is finished or unknown at once', async () => {
    const { archive } = archivePreset('small');
    const db = await archiveDb(archive);
    const { runner, types } = runnerOn(db);
    runner.receive({ type: 'cancel', id: 7 });
    expect(types(7)).toEqual(['cancelled']);
  });

  it('reports a failure as an error of that build, and goes on to the next', { timeout: SLOW }, async () => {
    const { archive } = archivePreset('small');
    const db = await archiveDb(archive);
    const sent: FromGraphWorker[] = [];
    let opens = 0;
    const runner = new GraphRunner({
      post: (message) => sent.push(message),
      open: () => (++opens === 1 ? Promise.reject(new Error('The archive is unavailable')) : Promise.resolve(db)),
    });
    runner.receive({ type: 'build', id: 1, filters: {} });
    await runner.idle();
    expect(sent.filter((message) => message.id === 1).at(-1)).toEqual({ type: 'error', id: 1, message: 'The archive is unavailable' });

    runner.receive({ type: 'build', id: 2, filters: {} });
    await runner.idle();
    expect(sent.filter((message) => message.id === 2).at(-1)).toEqual({ type: 'done', id: 2, cached: false });
    expect(opens).toBe(2);
  });

  it('goes on to the next build when a message cannot be sent', { timeout: SLOW }, async () => {
    const { archive } = archivePreset('small');
    const db = await archiveDb(archive);
    const sent: FromGraphWorker[] = [];
    const runner = new GraphRunner({
      post: (message) => {
        // The page is gone for the first build: every message of it fails, its error too.
        if (message.id === 1) throw new Error('DataCloneError');
        sent.push(message);
      },
      open: () => Promise.resolve(db),
    });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      runner.receive({ type: 'build', id: 1, filters: {} });
      await runner.idle();
      expect(logged).toHaveBeenCalledOnce();
    } finally {
      logged.mockRestore();
    }
    runner.receive({ type: 'build', id: 2, filters: {} });
    await runner.idle();
    expect(sent.at(-1)).toEqual({ type: 'done', id: 2, cached: false });
  });

  it('answers a subject\'s connections, with their reasons, from the last graph sent, built or cached', { timeout: SLOW }, async () => {
    const { archive } = archivePreset('small');
    const db = await archiveDb(archive);
    const { runner, sent } = runnerOn(db);
    const answer = (id: number) => sent.map((item) => item.message).find((message) => message.type === 'connections' && message.id === id);

    // No graph yet: nothing known.
    runner.receive({ type: 'connections', id: 1, node: 'Q1' });
    expect(answer(1)).toEqual({ type: 'connections', id: 1, node: 'Q1', edges: null });

    runner.receive({ type: 'build', id: 1, filters: {} });
    await runner.idle();
    const build = buildGraph({ ...archive, removed: [], reading: [] });
    // The subject with the most edges, so that every reason it has is checked.
    const degree = new Map<string, number>();
    for (const edge of build.edges) for (const end of [edge.source, edge.target]) degree.set(end, (degree.get(end) ?? 0) + 1);
    const [node] = [...degree].sort((a, b) => b[1] - a[1])[0] ?? [];
    if (node === undefined) throw new Error('small has no edges');
    const expected = build.edges.filter((edge) => edge.source === node || edge.target === node);

    runner.receive({ type: 'connections', id: 2, node });
    expect(answer(2)).toEqual({ type: 'connections', id: 2, node, edges: expected });
    runner.receive({ type: 'connections', id: 3, node: 'no such subject' });
    expect(answer(3)).toMatchObject({ edges: null });

    // From a new worker, once it has opened the graph from the cache.
    const fresh = runnerOn(db);
    fresh.runner.receive({ type: 'build', id: 1, filters: {} });
    await fresh.runner.idle();
    fresh.runner.receive({ type: 'connections', id: 4, node });
    expect(fresh.sent.at(-1)?.message).toEqual({ type: 'connections', id: 4, node, edges: expected });
  });

  it('answers a subject\'s surroundings for Focus from the last graph sent, built or cached, after a build without subjects', { timeout: SLOW }, async () => {
    const { archive } = archivePreset('small');
    const db = await archiveDb(archive);
    const { runner, sent, graphOf } = runnerOn(db);
    const answer = (id: number) => sent.find((item) => item.message.type === 'focus' && item.message.id === id);

    // No graph yet: nothing known.
    runner.receive({ type: 'focus', id: 1, node: 'Q1', steps: 1 });
    expect(answer(1)?.message).toEqual({ type: 'focus', id: 1, node: 'Q1', steps: 1, focus: null });

    runner.receive({ type: 'build', id: 1, filters: {}, focus: true });
    await runner.idle();
    // Focus's build carries the counts and clusters, not the subjects and edges it does not draw.
    expect(graphOf(1)?.graph.nodes).toEqual([]);
    expect(graphOf(1)?.graph.edges.source).toHaveLength(0);
    expect(graphOf(1)?.graph.clusters.length).toBeGreaterThan(0);

    const build = buildGraph({ ...archive, removed: [], reading: [] });
    const clustering = clusterGraph(build, archive);
    const degree = new Map<string, number>();
    for (const edge of build.edges) for (const end of [edge.source, edge.target]) degree.set(end, (degree.get(end) ?? 0) + 1);
    const [node] = [...degree].sort((a, b) => b[1] - a[1])[0] ?? [];
    if (node === undefined) throw new Error('small has no edges');
    const expected = focusOn(build, node, 2);
    if (!expected) throw new Error('no focus');

    runner.receive({ type: 'focus', id: 2, node, steps: 2 });
    const sentFocus = answer(2);
    if (sentFocus?.message.type !== 'focus' || !sentFocus.message.focus) throw new Error('no focus answered');
    const view = sentFocus.message.focus;
    expect(view.graph.nodes.map((n) => n.id)).toEqual(expected.subjects.map((s) => s.id));
    expect(view.graph.nodes[0]?.id).toBe(node);
    expect([...view.rings]).toEqual(expected.subjects.map((s) => s.steps));
    expect([...view.xy]).toEqual([...expected.xy]);
    expect(view.found).toEqual(expected.found);
    expect(view.shown).toEqual(expected.shown);
    // Colours from the clusters, as in Explore.
    expect(view.graph.nodes.map((n) => n.topic)).toEqual(expected.subjects.map((s) => clustering.nodeTopics.get(s.id)?.topic));
    // The edges between the subjects shown, as indices of its own nodes.
    const ids = view.graph.nodes.map((n) => n.id);
    expect(Array.from(view.graph.edges.source, (s, e) => `${ids[s] ?? '?'}>${ids[view.graph.edges.target[e] ?? -1] ?? '?'}`)).toEqual(expected.edges.map((e) => `${build.edges[e]?.source ?? ''}>${build.edges[e]?.target ?? ''}`));
    // The panel's connections and the names of their other ends, shown or not.
    const connections = build.edges.filter((edge) => edge.source === node || edge.target === node);
    expect(view.connections).toEqual(connections);
    for (const edge of connections) {
      const other = edge.source === node ? edge.target : edge.source;
      expect(view.names[other]).toBe(build.nodes.find((n) => n.id === other)?.label);
    }
    // The arrays travel transferred.
    expect(sentFocus.transfer).toContain(view.xy.buffer);
    expect(sentFocus.transfer).toContain(view.rings.buffer);

    runner.receive({ type: 'focus', id: 3, node: 'no such subject', steps: 2 });
    expect(answer(3)?.message).toMatchObject({ focus: null });

    // From a new worker, once it has opened the graph from the cache.
    const fresh = runnerOn(db);
    fresh.runner.receive({ type: 'build', id: 1, filters: {}, focus: true });
    await fresh.runner.idle();
    expect(fresh.graphOf(1)?.cached).toBe(true);
    expect(fresh.graphOf(1)?.graph.nodes).toEqual([]);
    fresh.runner.receive({ type: 'focus', id: 4, node, steps: 1 });
    const cachedAnswer = fresh.sent.at(-1)?.message;
    if (cachedAnswer?.type !== 'focus') throw new Error('no focus answered');
    expect(cachedAnswer.focus?.graph.nodes.map((n) => n.id)).toEqual(focusOn(build, node, 1)?.subjects.map((s) => s.id));
  });

  it('gives an empty archive an empty graph', async () => {
    const db = await archiveDb({ pages: [], visits: [], aliases: [], facts: [], overrides: [], removed: [], reading: [] });
    const { runner, types, graphOf, positionsOf } = runnerOn(db);
    runner.receive({ type: 'build', id: 1, filters: {} });
    await runner.idle();
    expect(types(1).at(-1)).toBe('done');
    expect(graphOf(1)?.graph.nodes).toEqual([]);
    expect(positionsOf(1).at(-1)?.message).toMatchObject({ final: true, xy: new Float32Array(0) });
  });

  it('does not read a cached record of another format', { timeout: SLOW }, async () => {
    const { archive } = archivePreset('small');
    const db = await archiveDb(archive);
    const { runner, graphOf } = runnerOn(db);
    runner.receive({ type: 'build', id: 1, filters: {} });
    await runner.idle();
    const cached = await cachedRecord(db);
    await write(db, ['derived'], (tx) => tx.objectStore('derived').put({ name: CACHE_NAME, value: { ...cached, format: CACHE_FORMAT + 1 } }));

    runner.receive({ type: 'build', id: 2, filters: {} });
    await runner.idle();
    expect(graphOf(2)?.cached).toBe(false);
  });
});
