// Clusters (BRIEF.md section 10, "Clusters"): Louvain on the pruned, weighted subject graph with a
// fixed seed, clusters too small to read absorbed by their neighbours, subjects with no edge grouped
// by topic, each cluster named by its most connected subjects and coloured by its majority topic.
//
// A cluster keeps its id from one build to the next when it shares enough members with one of the
// last build: Louvain's community numbers change at every run, and colours, places on the map and
// the owner's names built on them would jump. The owner's name for a cluster is an override keyed
// by the cluster's id (PLAN.md section 2, invariant 7).
//
// Step 5 of the topic choice, the majority among a page's neighbours, is finished here: only the
// graph knows the neighbours. Pure and synchronous, for the graph worker, like `buildGraph`.

import { UndirectedGraph } from 'graphology';
import louvain from 'graphology-communities-louvain';
import {
  TOPICS,
  UNSORTED,
  chooseTopic,
  isTopicId,
  neighbourTopic,
  subjectTopics,
  topicName,
  type PageTopic,
  type TopicChoice,
  type TopicPage,
  type TopicReason,
} from '../core/topics';
import type { Archive, TopicId } from '../core/types';
import type { GraphBuild } from './build';
import { GRAPH_PARAMS, type GraphParams } from './params';

// ---------------------------------------------------------------------------------------------
// What goes in and what comes out

/**
 * What every cluster id starts with. Ids are override keys too, so they must never be a page key:
 * a page key starts with its site, and a node id is a page key or a Wikidata item.
 */
export const CLUSTER_PREFIX = 'cluster:';

/** What the id of a group of unconnected subjects starts with; its topic follows. */
export const UNCONNECTED_PREFIX = `${CLUSTER_PREFIX}unconnected:`;

export interface Cluster {
  /**
   * `cluster:` and the id of the subject it was first named after, kept for as long as the
   * cluster is matched from build to build; `cluster:unconnected:` and the topic for a group of
   * subjects with no edge.
   */
  id: string;
  /** Node ids: the highest weighted degree inside the cluster first, then the most visited, then in id order. */
  members: string[];
  /** The owner's name for it, or its first members' labels. */
  name: string;
  /** Whether `name` is the owner's. */
  named: boolean;
  /** The name it has when the owner gives it none: what the Map shows again when a name is taken away. */
  autoName: string;
  /** The topic most of its members have; `unsorted` only when none has one. */
  topic: PageTopic;
  /** The topic whose colour it is drawn in: its own when it is new, the one it had when it is matched. */
  colour: PageTopic;
  /** A group of subjects with no edge, by topic: "Unconnected · Science". */
  unconnected: boolean;
}

/** What a build needs to know of the last one: the cluster ids, their members and colours. */
export type PreviousCluster = Pick<Cluster, 'id' | 'members' | 'colour'>;

export interface Clustering {
  /** The largest first, then in id order. */
  clusters: Cluster[];
  /** Each node's cluster id, by node id: every node of the build has one. */
  clusterOf: Map<string, string>;
  /** Each node's topic: its pages' best (steps 1 to 4), else its neighbours' majority, else `unsorted`. */
  nodeTopics: Map<string, TopicChoice>;
  /** Each page's topic, by page key, for every page of the build: steps 1 to 6 of BRIEF.md section 9. */
  pageTopics: Map<string, TopicChoice>;
}

/** What the clustering reads of the archive besides the build: the facts behind the topics and the owner's overrides. */
export type ClusterArchive = Pick<Archive, 'pages' | 'facts' | 'overrides'>;

// ---------------------------------------------------------------------------------------------
// Helpers

function byCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** mulberry32: small, fast, and the same sequence for the same seed on every engine. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** The steps a choice can come from, the strongest first: how a subject picks among its pages. */
const REASON_RANK: Readonly<Record<TopicReason, number>> = { override: 0, own: 1, 'same-subject': 2, site: 3, neighbours: 4, unsorted: 5 };

const TOPIC_ORDER = new Map<string, number>(TOPICS.map((topic, index) => [topic.id, index]));

/** The topic most of `topics` are, ties to the first in `TOPICS`; `unsorted` is not counted. */
function majorityTopic(topics: Iterable<PageTopic>): PageTopic {
  const counts = new Map<TopicId, number>();
  for (const topic of topics) if (topic !== UNSORTED) counts.set(topic, (counts.get(topic) ?? 0) + 1);
  let best: TopicId | undefined;
  let bestCount = 0;
  for (const [topic, count] of counts) {
    if (count > bestCount || (count === bestCount && best !== undefined && (TOPIC_ORDER.get(topic) ?? 0) < (TOPIC_ORDER.get(best) ?? 0))) {
      best = topic;
      bestCount = count;
    }
  }
  return best ?? UNSORTED;
}

/** Undirected adjacency: for each node, its neighbours and the summed weight of every edge between them. */
interface Adjacency {
  neighbours: number[][];
  weights: number[][];
}

function adjacency(build: GraphBuild, index: ReadonlyMap<string, number>): Adjacency {
  const n = build.nodes.length;
  // Every edge between two subjects counts once in the sum, whatever its type and direction:
  // a trail both ways and a link are three reasons to put the two together.
  const pairs = new Map<number, number>();
  for (const edge of build.edges) {
    const a = index.get(edge.source);
    const b = index.get(edge.target);
    if (a === undefined || b === undefined || a === b) continue;
    const key = a < b ? a * n + b : b * n + a;
    pairs.set(key, (pairs.get(key) ?? 0) + edge.weight);
  }
  const neighbours: number[][] = Array.from({ length: n }, () => []);
  const weights: number[][] = Array.from({ length: n }, () => []);
  for (const key of [...pairs.keys()].sort((x, y) => x - y)) {
    const a = Math.floor(key / n);
    const b = key - a * n;
    const weight = pairs.get(key) ?? 0;
    neighbours[a]?.push(b);
    weights[a]?.push(weight);
    neighbours[b]?.push(a);
    weights[b]?.push(weight);
  }
  return { neighbours, weights };
}

// ---------------------------------------------------------------------------------------------
// Topics: steps 1 to 4 by page, a subject's best, then step 5 from the neighbours

interface Topics {
  /** Each node's topic from its own pages (steps 1 to 4), by node index. */
  own: (TopicChoice | undefined)[];
  /** Each page's choice from steps 1 to 4, by page key. */
  pages: Map<string, TopicChoice | undefined>;
}

function ownTopics(build: GraphBuild, archive: ClusterArchive): Topics {
  const facts = new Map(archive.facts.map((record) => [record.key, record]));
  const overrides = new Map(archive.overrides.map((record) => [record.key, record]));
  const topicPage = (key: string, site: TopicPage['site']): TopicPage => ({ key, site, facts: facts.get(key), override: overrides.get(key) });
  // Step 3 reads the Wikipedia articles of the archive, not only those of the build, so that a
  // filter on sites or a period does not change what a Treccani entry is about.
  const all = new Map(archive.pages.map((page) => [page.key, topicPage(page.key, page.site)]));
  const bySubject = subjectTopics([...all.values()].sort((x, y) => byCodeUnits(x.key, y.key)));

  const pages = new Map<string, TopicChoice | undefined>();
  const own = build.nodes.map((node) => {
    let best: TopicChoice | undefined;
    // `pages` is the most visited first, so between two pages of one rank the more read one wins.
    for (const key of node.pages) {
      const page = all.get(key);
      const choice = page === undefined ? undefined : chooseTopic(page, bySubject);
      pages.set(key, choice);
      if (choice !== undefined && (best === undefined || REASON_RANK[choice.reason] < REASON_RANK[best.reason])) best = choice;
    }
    return best;
  });
  return { own, pages };
}

/** Step 5 for each node: the majority among the topics its neighbours have from their own pages. */
function neighbourTopics(own: readonly (TopicChoice | undefined)[], graph: Adjacency): (TopicId | undefined)[] {
  return own.map((_, node) => {
    const topics = (graph.neighbours[node] ?? []).map((other) => {
      const topic = own[other]?.topic;
      return topic === undefined || topic === UNSORTED ? undefined : topic;
    });
    return neighbourTopic(topics);
  });
}

// ---------------------------------------------------------------------------------------------
// Communities

/** Louvain's communities for the nodes that have an edge, -1 for those that have none. */
function communities(graph: Adjacency, params: GraphParams): Int32Array {
  const n = graph.neighbours.length;
  const community = new Int32Array(n).fill(-1);
  const louvainGraph = new UndirectedGraph<Record<string, never>, { weight: number }>();
  for (let node = 0; node < n; node++) if ((graph.neighbours[node]?.length ?? 0) > 0) louvainGraph.addNode(String(node));
  if (louvainGraph.order === 0) return community;
  // Keyed by count: graphology's own keys cost a fifth of making this graph on `large` (task 5.6),
  // and its edges are kept in the order added whatever their keys, which is all Louvain reads.
  let edges = 0;
  for (let a = 0; a < n; a++) {
    const neighbours = graph.neighbours[a] ?? [];
    const weights = graph.weights[a] ?? [];
    for (let i = 0; i < neighbours.length; i++) {
      const b = neighbours[i] ?? -1;
      if (b > a) louvainGraph.addEdgeWithKey(String(edges++), String(a), String(b), { weight: weights[i] ?? 0 });
    }
  }
  const found = louvain(louvainGraph, { getEdgeWeight: 'weight', resolution: params.clusterResolution, rng: seededRandom(params.clusterSeed) });
  for (const [node, id] of Object.entries(found)) community[Number(node)] = id;
  return community;
}

/**
 * A cluster smaller than `minClusterSize` joins the neighbour cluster it has the most weight to,
 * the smallest first, until every small one is alone in its component. A merged small cluster
 * that is still small is looked at again.
 */
function absorbSmall(community: Int32Array, graph: Adjacency, minSize: number): void {
  const groups = new Map<number, number[]>();
  for (let node = 0; node < community.length; node++) {
    const id = community[node] ?? -1;
    if (id < 0) continue;
    const members = groups.get(id);
    if (members === undefined) groups.set(id, [node]);
    else members.push(node);
  }
  const lonely = new Set<number>();
  for (;;) {
    let small: number | undefined;
    for (const [id, members] of groups) {
      if (members.length >= minSize || lonely.has(id)) continue;
      const current = small === undefined ? undefined : groups.get(small);
      // Members are in index order, which is id order: the first breaks ties between equal sizes.
      if (current === undefined || members.length < current.length || (members.length === current.length && (members[0] ?? 0) < (current[0] ?? 0))) small = id;
    }
    if (small === undefined) return;
    const members = groups.get(small) ?? [];
    const toward = new Map<number, number>();
    for (const node of members) {
      const neighbours = graph.neighbours[node] ?? [];
      const weights = graph.weights[node] ?? [];
      for (let i = 0; i < neighbours.length; i++) {
        const other = community[neighbours[i] ?? -1] ?? -1;
        if (other !== small && other >= 0) toward.set(other, (toward.get(other) ?? 0) + (weights[i] ?? 0));
      }
    }
    let target: number | undefined;
    let targetWeight = -1;
    for (const [id, weight] of toward) {
      const first = groups.get(id)?.[0] ?? 0;
      if (weight > targetWeight || (weight === targetWeight && first < (groups.get(target ?? -1)?.[0] ?? Infinity))) {
        target = id;
        targetWeight = weight;
      }
    }
    if (target === undefined) {
      lonely.add(small);
      continue;
    }
    const into = groups.get(target) ?? [];
    for (const node of members) community[node] = target;
    groups.set(target, [...into, ...members].sort((x, y) => x - y));
    groups.delete(small);
    // The cluster it joined may have been lonely in nothing but size: look at it again.
    lonely.delete(target);
  }
}

// ---------------------------------------------------------------------------------------------
// Identity: matching with the last build, and ids for new clusters

interface Draft {
  members: number[];
  /** The member ids in their order in `Cluster.members`. */
  ids: string[];
  topic: PageTopic;
  id?: string;
  colour?: PageTopic;
}

/**
 * Each new cluster takes the id of the old one it shares the most members with (Jaccard), from
 * `keepJaccard` up, one old cluster for one new one, the closest pairs first.
 */
function matchPrevious(drafts: readonly Draft[], previous: readonly PreviousCluster[], keep: number): void {
  const old = previous.filter((cluster) => !cluster.id.startsWith(UNCONNECTED_PREFIX));
  const oldOf = new Map<string, number>();
  old.forEach((cluster, index) => {
    for (const member of cluster.members) if (!oldOf.has(member)) oldOf.set(member, index);
  });
  const sizes = old.map((cluster) => new Set(cluster.members).size);
  const pairs: { draft: number; old: number; jaccard: number; shared: number }[] = [];
  drafts.forEach((draft, index) => {
    const shared = new Map<number, number>();
    for (const id of draft.ids) {
      const at = oldOf.get(id);
      if (at !== undefined) shared.set(at, (shared.get(at) ?? 0) + 1);
    }
    for (const [at, count] of shared) {
      const jaccard = count / (draft.ids.length + (sizes[at] ?? 0) - count);
      if (jaccard >= keep) pairs.push({ draft: index, old: at, jaccard, shared: count });
    }
  });
  pairs.sort((x, y) => y.jaccard - x.jaccard || y.shared - x.shared || byCodeUnits(old[x.old]?.id ?? '', old[y.old]?.id ?? '') || x.draft - y.draft);
  const usedOld = new Set<number>();
  for (const pair of pairs) {
    const draft = drafts[pair.draft];
    const cluster = old[pair.old];
    if (draft === undefined || cluster === undefined || draft.id !== undefined || usedOld.has(pair.old)) continue;
    usedOld.add(pair.old);
    draft.id = cluster.id;
    // A colour is kept so that the map does not change under the owner's eyes, but grey is only
    // what a cluster wears before enrichment has said what any of its members is about.
    const colour = cluster.colour;
    draft.colour = (colour === UNSORTED || !isTopicId(colour)) && draft.topic !== UNSORTED ? draft.topic : colour;
  }
}

/**
 * A new cluster is called after a member: one the owner has named a cluster after, if there is
 * one, so that a name outlives a lost cache or another device; else its most connected member.
 * An id of the last build is never given to a new cluster: that cluster did not keep it.
 */
function assignNewIds(drafts: readonly Draft[], previous: readonly PreviousCluster[], names: ReadonlyMap<string, string>): void {
  const taken = new Set<string>(previous.map((cluster) => cluster.id));
  for (const draft of drafts) if (draft.id !== undefined) taken.add(draft.id);
  for (const draft of drafts) {
    if (draft.id !== undefined) continue;
    const free = draft.ids.map((member) => CLUSTER_PREFIX + member).filter((id) => !taken.has(id));
    let id = free.find((candidate) => names.has(candidate)) ?? free[0];
    if (id === undefined) {
      const base = CLUSTER_PREFIX + (draft.ids[0] ?? '');
      let suffix = 2;
      while (taken.has(`${base}#${String(suffix)}`)) suffix++;
      id = `${base}#${String(suffix)}`;
    }
    taken.add(id);
    draft.id = id;
    draft.colour = draft.topic;
  }
}

// ---------------------------------------------------------------------------------------------
// The clustering

/**
 * The clusters of a build. `previous` is the last build's clusters: those that share at least
 * `keepJaccard` of their members with a new one give it their id, colour and the owner's name.
 */
export function clusterGraph(build: GraphBuild, archive: ClusterArchive, previous: readonly PreviousCluster[] = [], params: GraphParams = GRAPH_PARAMS): Clustering {
  const nodes = build.nodes;
  const index = new Map(nodes.map((node, at) => [node.id, at]));
  const graph = adjacency(build, index);

  const topics = ownTopics(build, archive);
  const majority = neighbourTopics(topics.own, graph);
  const nodeTopic = (node: number): TopicChoice => {
    const own = topics.own[node];
    if (own !== undefined) return own;
    const fromNeighbours = majority[node];
    return fromNeighbours === undefined ? { topic: UNSORTED, reason: 'unsorted' } : { topic: fromNeighbours, reason: 'neighbours' };
  };
  const nodeTopics = new Map(nodes.map((node, at) => [node.id, nodeTopic(at)]));
  const pageTopics = new Map<string, TopicChoice>();
  nodes.forEach((node, at) => {
    const fromNeighbours = majority[at];
    for (const key of node.pages) {
      const choice = topics.pages.get(key);
      pageTopics.set(key, choice ?? (fromNeighbours === undefined ? { topic: UNSORTED, reason: 'unsorted' } : { topic: fromNeighbours, reason: 'neighbours' }));
    }
  });
  const topicOf = (node: number): PageTopic => nodeTopics.get(nodes[node]?.id ?? '')?.topic ?? UNSORTED;

  const community = communities(graph, params);
  absorbSmall(community, graph, params.minClusterSize);

  // Louvain's communities, and the subjects with no edge by topic.
  const groups = new Map<number, number[]>();
  const unconnected = new Map<PageTopic, number[]>();
  const add = <K>(map: Map<K, number[]>, key: K, node: number): void => {
    const members = map.get(key);
    if (members === undefined) map.set(key, [node]);
    else members.push(node);
  };
  for (let node = 0; node < nodes.length; node++) {
    const id = community[node] ?? -1;
    if (id < 0) add(unconnected, topicOf(node), node);
    else add(groups, id, node);
  }
  // Members are ranked by their weighted degree inside the cluster: the first name it.
  const inner = new Float64Array(nodes.length);
  for (let node = 0; node < nodes.length; node++) {
    const neighbours = graph.neighbours[node] ?? [];
    const weights = graph.weights[node] ?? [];
    for (let i = 0; i < neighbours.length; i++) if (community[neighbours[i] ?? -1] === community[node]) inner[node] = (inner[node] ?? 0) + (weights[i] ?? 0);
  }
  const rank = (x: number, y: number): number =>
    (inner[y] ?? 0) - (inner[x] ?? 0) || (nodes[y]?.visits ?? 0) - (nodes[x]?.visits ?? 0) || byCodeUnits(nodes[x]?.id ?? '', nodes[y]?.id ?? '');

  const drafts: Draft[] = [...groups.values()].map((members) => {
    const ranked = [...members].sort(rank);
    return { members: ranked, ids: ranked.map((node) => nodes[node]?.id ?? ''), topic: majorityTopic(ranked.map(topicOf)) };
  });
  // The order ids are handed out in: the largest first, then by the most connected member.
  drafts.sort((x, y) => y.members.length - x.members.length || byCodeUnits(x.ids[0] ?? '', y.ids[0] ?? ''));

  const names = new Map<string, string>();
  for (const override of archive.overrides) {
    const name = override.name?.trim();
    if (override.key.startsWith(CLUSTER_PREFIX) && name !== undefined && name !== '') names.set(override.key, name);
  }
  matchPrevious(drafts, previous, params.keepJaccard);
  assignNewIds(drafts, previous, names);

  const clusters: Cluster[] = drafts.map((draft) => {
    const id = draft.id ?? '';
    const own = names.get(id);
    const label = draft.members.slice(0, params.nameSubjects).map((node) => nodes[node]?.label ?? '').join(', ');
    return { id, members: draft.ids, name: own ?? label, named: own !== undefined, autoName: label, topic: draft.topic, colour: draft.colour ?? draft.topic, unconnected: false };
  });
  for (const [topic, members] of unconnected) {
    const id = UNCONNECTED_PREFIX + topic;
    const own = names.get(id);
    const ranked = [...members].sort(rank);
    const label = `Unconnected · ${topicName(topic)}`;
    clusters.push({
      id,
      members: ranked.map((node) => nodes[node]?.id ?? ''),
      name: own ?? label,
      named: own !== undefined,
      autoName: label,
      topic,
      colour: topic,
      unconnected: true,
    });
  }
  clusters.sort((x, y) => y.members.length - x.members.length || byCodeUnits(x.id, y.id));

  const clusterOf = new Map<string, string>();
  for (const cluster of clusters) for (const member of cluster.members) clusterOf.set(member, cluster.id);
  return { clusters, clusterOf, nodeTopics, pageTopics };
}
