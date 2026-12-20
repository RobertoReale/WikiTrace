// Clusters (BRIEF.md section 10, "Clusters", PLAN.md task 4.2): seeded Louvain on the pruned
// graph, small clusters absorbed, subjects with no edge grouped by topic, names and majority
// topics, ids kept from one build to the next, the owner's names (PLAN.md section 2, invariants 6
// and 7), and step 5 of the topic choice (BRIEF.md section 9).

import { describe, expect, it } from 'vitest';
import type { Archive, Facts, Override, Page, SiteId } from '../../src/core/types';
import { buildGraph, type GraphBuild, type GraphEdge, type GraphNode } from '../../src/graph/build';
import { clusterGraph, type Cluster, type Clustering } from '../../src/graph/clusters';
import { GRAPH_PARAMS } from '../../src/graph/params';
import { Random, archivePreset, type ArchiveTruth } from '../fixtures/archive';

// ---------------------------------------------------------------------------------------------
// Builds by hand: the clustering reads only nodes, edges, pages, facts and overrides

interface NodeSpec {
  id: string;
  visits?: number;
  /** One upstream topic of a Wikipedia page, scored 0.9, so that the node's topic is known. */
  raw?: string;
  /** A Treccani page's categories instead of a Wikipedia page. */
  treccani?: string[];
}

const RAW: Record<string, string> = {
  science: 'STEM.Physics',
  history: 'History_and_Society.History',
  arts: 'Culture.Literature',
  sports: 'Culture.Sports',
};

function keyOf(spec: NodeSpec): string {
  return spec.treccani !== undefined ? `treccani:vocabolario/${spec.id}` : `wiki:it:${spec.id}`;
}

function handMade(specs: readonly NodeSpec[], pairs: readonly [string, string, number][], overrides: Override[] = []): { build: GraphBuild; archive: Archive } {
  const sorted = [...specs].sort((x, y) => (x.id < y.id ? -1 : 1));
  const nodes: GraphNode[] = sorted.map((spec) => ({
    id: spec.id,
    label: spec.id,
    pages: [keyOf(spec)],
    sites: [spec.treccani !== undefined ? 'treccani' : 'wikipedia'],
    visits: spec.visits ?? 1,
    firstVisit: 0,
    lastVisit: 0,
  }));
  const edges: GraphEdge[] = pairs.map(([a, b, weight]) => {
    const [source, target] = a < b ? [a, b] : [b, a];
    return { type: 'link', source, target, weight, reason: { both: false } };
  });
  edges.sort((x, y) => (x.source < y.source ? -1 : x.source > y.source ? 1 : x.target < y.target ? -1 : x.target > y.target ? 1 : 0));
  const pages: Page[] = sorted.map((spec) => ({
    key: keyOf(spec),
    site: (spec.treccani !== undefined ? 'treccani' : 'wikipedia') satisfies SiteId,
    kind: 'article',
    url: `https://example.org/${spec.id}`,
    title: spec.id,
    firstVisit: 0,
    lastVisit: 0,
    visitCount: spec.visits ?? 1,
  }));
  const facts: Facts[] = sorted.map((spec) => ({
    key: keyOf(spec),
    rawTopics: spec.raw !== undefined ? { [RAW[spec.raw] ?? spec.raw]: 0.9 } : {},
    categories: spec.treccani ?? [],
    tags: [],
    concepts: [],
    linkHashes: new Float64Array(),
    titleHashes: new Float64Array(),
    status: 'done',
    fetchedAt: 0,
    version: 1,
  }));
  const zero = { trail: 0, link: 0, about: 0, shared: 0 };
  const build: GraphBuild = {
    nodes,
    edges,
    counts: { subjects: nodes.length, shownSubjects: nodes.length, otherPages: 0, edgesFound: zero, edgesOfHiddenSubjects: zero, edgesPruned: zero, edgesOverCap: zero, edgesShown: zero },
  };
  return { build, archive: { pages, visits: [], aliases: [], facts, overrides, removed: [], reading: [] } };
}

/** A clique of `ids`, every pair at `weight`. */
function clique(ids: readonly string[], weight = 1): [string, string, number][] {
  const pairs: [string, string, number][] = [];
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) pairs.push([ids[i] ?? '', ids[j] ?? '', weight]);
  return pairs;
}

function names(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => `${prefix}${String(i + 1)}`);
}

function clusterOfNode(result: Clustering, node: string): Cluster | undefined {
  const id = result.clusterOf.get(node);
  return result.clusters.find((cluster) => cluster.id === id);
}

// ---------------------------------------------------------------------------------------------
// The presets

/** Normalised mutual information of two labellings of the same items, normalised by the mean entropy. */
function nmi(truth: readonly number[], found: readonly string[]): number {
  const n = truth.length;
  const count = <T>(items: readonly T[]): Map<T, number> => {
    const counts = new Map<T, number>();
    for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
    return counts;
  };
  const a = count(truth);
  const b = count(found);
  const joint = count(truth.map((t, i) => `${String(t)}\u0000${found[i] ?? ''}`));
  const entropy = (counts: Map<unknown, number>): number => [...counts.values()].reduce((sum, c) => sum - (c / n) * Math.log(c / n), 0);
  let mutual = 0;
  for (const [pair, c] of joint) {
    const [t, f] = pair.split('\u0000');
    mutual += (c / n) * Math.log((c * n) / ((a.get(Number(t)) ?? 1) * (b.get(f ?? '') ?? 1)));
  }
  return (2 * mutual) / (entropy(a) + entropy(b));
}

/** The archive without `share` of its pages, picked at random, with their visits, facts and aliases. */
function withoutPages(archive: Archive, share: number, seed: number): { archive: Archive; left: Set<string> } {
  const rng = new Random(seed);
  const keys = archive.pages.map((page) => page.key).sort();
  const left = new Set(rng.sample(keys, Math.round(keys.length * share)));
  return {
    left,
    archive: {
      ...archive,
      pages: archive.pages.filter((page) => !left.has(page.key)),
      visits: archive.visits.filter((visit) => !left.has(visit.page)),
      facts: archive.facts.filter((record) => !left.has(record.key)),
      aliases: archive.aliases.filter((alias) => !left.has(alias.key)),
    },
  };
}

describe('the medium preset', () => {
  let cache: { archive: Archive; truth: ArchiveTruth; build: GraphBuild; result: Clustering } | undefined;
  const medium = (): { archive: Archive; truth: ArchiveTruth; build: GraphBuild; result: Clustering } => {
    if (cache !== undefined) return cache;
    const { archive, truth } = archivePreset('medium');
    const build = buildGraph(archive);
    cache = { archive, truth, build, result: clusterGraph(build, archive) };
    return cache;
  };

  it('recovers the themed communities: normalised mutual information of at least 0.8 over the pages that have facts', () => {
    const { truth, build, result } = medium();
    const noFacts = new Set(truth.noFacts);
    const expected: number[] = [];
    const found: string[] = [];
    for (const node of build.nodes) {
      for (const page of node.pages) {
        if (noFacts.has(page)) continue;
        const community = truth.community.get(page);
        if (community === undefined) continue;
        expected.push(community);
        found.push(result.clusterOf.get(node.id) ?? '');
      }
    }
    expect(expected.length).toBeGreaterThan(1500);
    expect(nmi(expected, found)).toBeGreaterThanOrEqual(0.8);
    // Louvain found clusters of the themes' size, not a few giant ones that a lucky score could hide.
    expect(result.clusters.filter((cluster) => !cluster.unconnected).length).toBeGreaterThanOrEqual(truth.communities.length * 0.75);
  });

  it('gives every node a cluster, and each node is in exactly one', () => {
    const { build, result } = medium();
    const ids = build.nodes.map((node) => node.id);
    expect(ids.filter((id) => !result.clusterOf.has(id))).toEqual([]);
    const members = result.clusters.flatMap((cluster) => cluster.members);
    expect(members.length).toBe(ids.length);
    expect(new Set(members)).toEqual(new Set(ids));
    expect(new Set(result.clusters.map((cluster) => cluster.id)).size).toBe(result.clusters.length);
  });

  // Seed 8 leaves out pages that change the most connected member of 6 of the 40 clusters: ids
  // named after that member alone would keep only 85 %, so this needs the matching.
  const LEFT_OUT_SEED = 8;

  it('keeps the id of at least 90 % of the clusters when 2 % new pages are added', () => {
    const { archive, build, result } = medium();
    const before = withoutPages(archive, 0.02, LEFT_OUT_SEED).archive;
    const old = clusterGraph(buildGraph(before), before);
    const now = clusterGraph(build, archive, old.clusters);
    const ids = new Set(now.clusters.map((cluster) => cluster.id));
    const connected = old.clusters.filter((cluster) => !cluster.unconnected);
    const kept = connected.filter((cluster) => ids.has(cluster.id));
    expect(connected.length).toBeGreaterThan(20);
    expect(kept.length / connected.length).toBeGreaterThanOrEqual(0.9);
    expect(old.clusters.filter((cluster) => ids.has(cluster.id)).length / old.clusters.length).toBeGreaterThanOrEqual(0.9);
    // The last build changes which ids the clusters have, never who is in them.
    const partition = (clustering: Clustering): string[] => clustering.clusters.map((cluster) => cluster.members.join('\n')).sort();
    expect(partition(now)).toEqual(partition(result));
  });

  it('keeps the name the owner gave a cluster after new pages and a rebuild', () => {
    const { archive, build } = medium();
    const before = withoutPages(archive, 0.02, LEFT_OUT_SEED).archive;
    const old = clusterGraph(buildGraph(before), before);
    const renamed = old.clusters.filter((cluster) => !cluster.unconnected)[3];
    if (renamed === undefined) throw new Error('no cluster to rename');
    const overrides: Override[] = [{ key: renamed.id, name: 'Le mie letture' }];
    const now = clusterGraph(build, { ...archive, overrides }, old.clusters);
    const after = now.clusters.find((cluster) => cluster.id === renamed.id);
    expect(after?.name).toBe('Le mie letture');
    expect(after?.named).toBe(true);
    // The name went to the cluster that holds most of the old one's members.
    const members = new Set(after?.members);
    expect(renamed.members.filter((member) => members.has(member)).length / renamed.members.length).toBeGreaterThan(0.9);
    expect(now.clusters.filter((cluster) => cluster.name === 'Le mie letture')).toHaveLength(1);
  });

  it('gives the same clusters for the same archive in any insertion order', () => {
    const { archive, build, result } = medium();
    const rng = new Random(11);
    const shuffled: Archive = { ...archive, pages: rng.shuffle([...archive.pages]), facts: rng.shuffle([...archive.facts]) };
    const again = clusterGraph(buildGraph(shuffled), shuffled);
    expect(again).toEqual(result);
    expect(clusterGraph(build, archive)).toEqual(result);
  });
});

// ---------------------------------------------------------------------------------------------
// By hand

describe('communities', () => {
  const A = names('a', 6);
  const B = names('b', 6);

  it('finds two groups joined by a weak edge, each named by the three subjects most connected inside it', () => {
    const specs: NodeSpec[] = [...A, ...B].map((id) => ({ id, visits: id === 'a3' ? 9 : 1 }));
    // a4, a5 and a6 have more weight inside the group; a1's edge to b1 is outside it and does not count.
    const pairs = [...clique(A), ...clique(B), ['a4', 'a5', 2], ['a4', 'a6', 1], ['a1', 'b1', 0.1]] as [string, string, number][];
    const { build, archive } = handMade(specs, pairs);
    const result = clusterGraph(build, archive);
    expect(result.clusters).toHaveLength(2);
    const a = clusterOfNode(result, 'a1');
    expect(a?.members).toEqual(['a4', 'a5', 'a6', 'a3', 'a1', 'a2']);
    expect(a?.name).toBe('a4, a5, a6');
    expect(a?.named).toBe(false);
    expect(a?.id).toBe('cluster:a4');
    expect(new Set(clusterOfNode(result, 'b1')?.members)).toEqual(new Set(B));
  });

  it('is the same every time: Louvain runs with a fixed seed', () => {
    const ids = names('n', 40);
    const rng = new Random(3);
    const pairs: [string, string, number][] = [];
    for (let i = 0; i < 120; i++) pairs.push([rng.pick(ids), rng.pick(ids), rng.between(0.2, 2)]);
    const { build, archive } = handMade(ids.map((id) => ({ id })), pairs.filter(([x, y]) => x !== y));
    const first = clusterGraph(build, archive);
    for (let i = 0; i < 5; i++) expect(clusterGraph(build, archive)).toEqual(first);
  });

  it('merges a cluster smaller than 5 into the neighbour cluster it is most connected to', () => {
    const T = ['t1', 't2', 't3'];
    const pairs = [...clique(A), ...clique(B), ...clique(T, 10), ['t1', 'a1', 0.3], ['t2', 'b1', 0.2]] as [string, string, number][];
    const { build, archive } = handMade([...A, ...B, ...T].map((id) => ({ id })), pairs);
    const result = clusterGraph(build, archive);
    expect(result.clusters).toHaveLength(2);
    expect(new Set(clusterOfNode(result, 't1')?.members)).toEqual(new Set([...A, ...T]));
    // The triangle is the most connected inside its new cluster, so it names it.
    expect(clusterOfNode(result, 'a1')?.name).toBe('t1, t2, t3');
    // The size is a parameter: at 3, the triangle is big enough to stay.
    const kept = clusterGraph(build, archive, [], { ...GRAPH_PARAMS, minClusterSize: 3 });
    expect(new Set(clusterOfNode(kept, 't1')?.members)).toEqual(new Set(T));
  });

  it('leaves a small group alone when it has no neighbour to join', () => {
    const { build, archive } = handMade([...A, 'p1', 'p2'].map((id) => ({ id })), [...clique(A), ['p1', 'p2', 1]]);
    const result = clusterGraph(build, archive);
    expect(result.clusters.map((cluster) => cluster.members.length)).toEqual([6, 2]);
    expect(clusterOfNode(result, 'p1')?.unconnected).toBe(false);
  });

  it('groups the subjects that have no edge by topic, and every node has a cluster', () => {
    const specs: NodeSpec[] = [
      ...A.map((id) => ({ id, raw: 'science' })),
      { id: 'x1', raw: 'science' },
      { id: 'x2', raw: 'science', visits: 4 },
      { id: 'y', raw: 'history' },
      { id: 'z' },
    ];
    const { build, archive } = handMade(specs, clique(A));
    const result = clusterGraph(build, archive);
    const byId = new Map(result.clusters.map((cluster) => [cluster.id, cluster]));
    expect(byId.get('cluster:unconnected:science')).toEqual({
      id: 'cluster:unconnected:science',
      members: ['x2', 'x1'],
      name: 'Unconnected · Science & mathematics',
      named: false,
      autoName: 'Unconnected · Science & mathematics',
      topic: 'science',
      colour: 'science',
      unconnected: true,
    });
    expect(byId.get('cluster:unconnected:history')?.name).toBe('Unconnected · History & war');
    expect(byId.get('cluster:unconnected:unsorted')?.name).toBe('Unconnected · Unsorted');
    expect(byId.get('cluster:unconnected:unsorted')?.members).toEqual(['z']);
    expect(result.clusters).toHaveLength(4);
    expect([...result.clusterOf.keys()].sort()).toEqual(build.nodes.map((node) => node.id));
  });

  it('gives nothing for an empty build', () => {
    const { build, archive } = handMade([], []);
    expect(clusterGraph(build, archive)).toEqual({ clusters: [], clusterOf: new Map(), nodeTopics: new Map(), pageTopics: new Map() });
  });
});

describe('topics', () => {
  const A = names('a', 6);

  it('colours a cluster by the topic most of its members have, ties to the first topic of the list', () => {
    const mostly = handMade(
      A.map((id, i) => ({ id, ...(i < 3 ? { raw: 'science' } : i < 5 ? { raw: 'history' } : {}) })),
      clique(A),
    );
    const one = clusterGraph(mostly.build, mostly.archive).clusters[0];
    expect([one?.topic, one?.colour]).toEqual(['science', 'science']);
    // Three and three: history comes before science in BRIEF.md section 9's list.
    const tied = handMade(A.map((id, i) => ({ id, raw: i < 3 ? 'science' : 'history' })), clique(A));
    expect(clusterGraph(tied.build, tied.archive).clusters[0]?.topic).toBe('history');
    const none = handMade(A.map((id) => ({ id })), clique(A));
    expect(clusterGraph(none.build, none.archive).clusters[0]?.topic).toBe('unsorted');
  });

  it('step 5: a subject with no topic of its own takes the one more than half of at least three neighbours have', () => {
    const specs: NodeSpec[] = [
      { id: 's1', raw: 'science' },
      { id: 's2', raw: 'science' },
      { id: 's3', raw: 'science' },
      { id: 't1', raw: 'history' },
      { id: 'h' },
      { id: 'u' },
      { id: 'v', raw: 'arts' },
      { id: 'w' },
      { id: 'c', treccani: ['Scienze', 'Botanica'] },
    ];
    const pairs: [string, string, number][] = [
      ['h', 's1', 1], ['h', 's2', 1], ['h', 's3', 1], ['h', 't1', 1],
      ['u', 's1', 1], ['u', 's2', 1],
      ['v', 's1', 1], ['v', 's2', 1], ['v', 's3', 1],
      // w's neighbours: h, whose topic comes from step 5 and is not counted, s1 and t1.
      ['w', 'h', 1], ['w', 's1', 1], ['w', 't1', 1],
      ['c', 's1', 1], ['c', 's2', 1], ['c', 's3', 1],
    ];
    const { build, archive } = handMade(specs, pairs);
    const result = clusterGraph(build, archive);
    expect(result.nodeTopics.get('h')).toEqual({ topic: 'science', reason: 'neighbours' });
    expect(result.pageTopics.get('wiki:it:h')).toEqual({ topic: 'science', reason: 'neighbours' });
    expect(result.nodeTopics.get('u')).toEqual({ topic: 'unsorted', reason: 'unsorted' });
    expect(result.pageTopics.get('wiki:it:u')).toEqual({ topic: 'unsorted', reason: 'unsorted' });
    expect(result.nodeTopics.get('v')).toEqual({ topic: 'arts', reason: 'own' });
    expect(result.nodeTopics.get('w')).toEqual({ topic: 'unsorted', reason: 'unsorted' });
    expect(result.nodeTopics.get('c')).toEqual({ topic: 'life', reason: 'site' });
    expect(result.pageTopics.size).toBe(specs.length);
  });

  it("step 3 reads the archive's Wikipedia article even when the build leaves it out", () => {
    const { build, archive } = handMade([{ id: 'entry', treccani: [] }], []);
    const shared = archive.facts[0];
    if (shared === undefined) throw new Error('no facts');
    shared.qid = 'Q7';
    archive.pages.push({ key: 'wiki:it:Voce', site: 'wikipedia', kind: 'article', url: 'https://example.org/v', title: 'Voce', firstVisit: 0, lastVisit: 0, visitCount: 1 });
    archive.facts.push({ ...shared, key: 'wiki:it:Voce', categories: [], rawTopics: { 'STEM.Physics': 0.8 } });
    expect(clusterGraph(build, archive).pageTopics.get('treccani:vocabolario/entry')).toEqual({ topic: 'science', reason: 'same-subject' });
  });

  it("the owner's topic for a page wins over its own and its neighbours'", () => {
    const { build, archive } = handMade(A.map((id) => ({ id, raw: 'science' })), clique(A), [{ key: 'wiki:it:a1', topic: 'sports' }]);
    const result = clusterGraph(build, archive);
    expect(result.nodeTopics.get('a1')).toEqual({ topic: 'sports', reason: 'override' });
    expect(result.clusters[0]?.topic).toBe('science');
  });
});

describe('ids kept between builds', () => {
  const N = names('n', 6);
  const M = names('m', 6);
  // n1 is the most visited, so with every member as connected as the others it is first.
  const specs = (ids: readonly string[], topic = 'science'): NodeSpec[] => ids.map((id, i) => ({ id, raw: topic, visits: 10 - i }));

  it('keeps the id and colour of a cluster of the last build that shares at least 30 % of its members', () => {
    const { build, archive } = handMade(specs(N), clique(N));
    const keep = clusterGraph(build, archive, [{ id: 'cluster:old', members: ['n1', 'n2', 'n3', 'o1', 'o2', 'o3', 'o4'], colour: 'arts' }]);
    expect(keep.clusters[0]).toMatchObject({ id: 'cluster:old', colour: 'arts', topic: 'science' });
    // 3 of 11 is under 30 %: a new cluster, named after its first member, in its own colour.
    const lose = clusterGraph(build, archive, [{ id: 'cluster:old', members: ['n1', 'n2', 'n3', 'o1', 'o2', 'o3', 'o4', 'o5'], colour: 'arts' }]);
    expect(lose.clusters[0]).toMatchObject({ id: 'cluster:n1', colour: 'science' });
  });

  it('keeps the id when the most connected member changes', () => {
    const first = handMade(specs(N), clique(N));
    const old = clusterGraph(first.build, first.archive);
    expect(old.clusters[0]?.id).toBe('cluster:n1');
    const pairs = [...clique(N), ...N.map((id) => ['n0', id, 3] as [string, string, number])];
    const second = handMade([{ id: 'n0', raw: 'science' }, ...specs(N)], pairs);
    const now = clusterGraph(second.build, second.archive, old.clusters);
    expect(now.clusters[0]?.id).toBe('cluster:n1');
    expect(now.clusters[0]?.name).toBe('n0, n1, n2');
  });

  it('gives an old id to one new cluster only, the closest', () => {
    const { build, archive } = handMade([...specs(N), ...specs(M)], [...clique(N), ...clique(M), ['n1', 'm1', 0.1]]);
    // n: 4 of 9 shared; m: 3 of 10.
    const result = clusterGraph(build, archive, [{ id: 'cluster:old', members: ['n1', 'n2', 'n3', 'n4', 'm1', 'm2', 'm3'], colour: 'arts' }]);
    expect(clusterOfNode(result, 'n1')?.id).toBe('cluster:old');
    expect(clusterOfNode(result, 'm1')?.id).toBe('cluster:m1');
  });

  it('never gives a new cluster an id of the last build', () => {
    const { build, archive } = handMade(specs(N), clique(N));
    const result = clusterGraph(build, archive, [
      { id: 'cluster:n1', members: ['z1', 'z2', 'z3'], colour: 'arts' },
      { id: 'cluster:unconnected:science', members: N, colour: 'science' },
    ]);
    expect(result.clusters[0]?.id).toBe('cluster:n2');
  });

  it('lets a kept grey give way to the topic the cluster now has', () => {
    const { build, archive } = handMade(specs(N), clique(N));
    const result = clusterGraph(build, archive, [{ id: 'cluster:old', members: N, colour: 'unsorted' }]);
    expect(result.clusters[0]).toMatchObject({ id: 'cluster:old', colour: 'science' });
  });
});

describe("the owner's names", () => {
  const N = names('n', 6);
  const specs = N.map((id, i) => ({ id, raw: 'science', visits: 10 - i }));

  it('names a cluster as the owner did, and ignores a blank name', () => {
    const named = handMade(specs, clique(N), [{ key: 'cluster:n1', name: '  Fisica  ' }]);
    expect(clusterGraph(named.build, named.archive).clusters[0]).toMatchObject({ id: 'cluster:n1', name: 'Fisica', named: true });
    const blank = handMade(specs, clique(N), [{ key: 'cluster:n1', name: '   ' }]);
    expect(clusterGraph(blank.build, blank.archive).clusters[0]).toMatchObject({ name: 'n1, n2, n3', named: false });
  });

  it('finds a named cluster again with no last build, by the subject it was named after', () => {
    // The owner named the cluster when n3 was its first member; now n1 is, and the cache is gone.
    const { build, archive } = handMade(specs, clique(N), [{ key: 'cluster:n3', name: 'Fisica' }]);
    expect(clusterGraph(build, archive).clusters[0]).toMatchObject({ id: 'cluster:n3', name: 'Fisica', named: true });
  });

  it('does not give the name of a cluster that ended to a new one', () => {
    const { build, archive } = handMade(specs, clique(N), [{ key: 'cluster:n3', name: 'Vecchio' }]);
    const result = clusterGraph(build, archive, [{ id: 'cluster:n3', members: ['q1', 'q2', 'q3', 'q4', 'q5'], colour: 'arts' }]);
    expect(result.clusters[0]).toMatchObject({ id: 'cluster:n1', name: 'n1, n2, n3', named: false });
  });

  it('names a group of unconnected subjects as the owner did', () => {
    const { build, archive } = handMade([{ id: 'x', raw: 'science' }], [], [{ key: 'cluster:unconnected:science', name: 'Sparse' }]);
    expect(clusterGraph(build, archive).clusters[0]).toMatchObject({ name: 'Sparse', named: true, unconnected: true });
  });
});
