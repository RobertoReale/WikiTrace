// Explore's filters (BRIEF.md section 11, PLAN.md task 5.3): site, topic, edge type and period.
//
// Site, topic and edge type act on the graph already drawn, at once: they only decide which
// subjects and edges the renderer hides, which for `large` is a pass over 10,000 subjects and
// 60,000 edges. The period changes what the graph is made of (a subject's visits, its trails,
// which subjects there are at all), so it rebuilds the graph in the worker (`buildFiltersOf`).
//
// A subject shows when one of its sites and its topic are let in; an edge shows when both its
// subjects show and its type is let in. A filter left out lets everything in; a filter that lets
// nothing in hides everything, which the view says.
//
// The Map opens Explore limited to one cluster (task 5.4): a subject must then be in it too. The
// cluster is named by its id, which stays from build to build while the cluster lasts.
//
// Kept apart from the view so that it is tested in plain Node.

import { TOPICS, UNSORTED, type PageTopic } from '../../core/topics';
import type { SiteId } from '../../core/types';
import { EDGE_TYPES, type EdgeType, type GraphCounts, type GraphFilters } from '../../graph/build';
import { CLUSTER_PREFIX } from '../../graph/cluster-id';
import type { GraphView } from '../../worker/protocol';

/** Every site a subject can be read on, in the order the interface shows them. */
export const SITE_IDS: readonly SiteId[] = ['wikipedia', 'treccani', 'ilpost', 'custom'];
/** Every topic, in the order of the legend: the closed list, then `unsorted`. */
export const TOPIC_IDS: readonly PageTopic[] = [...TOPICS.map((topic) => topic.id), UNSORTED];

export interface ExploreFilters {
  /** The sites let in; undefined lets in all. */
  sites?: readonly SiteId[];
  /** The topics let in; undefined lets in all. */
  topics?: readonly PageTopic[];
  /** The edge types let in; undefined lets in all. */
  edges?: readonly EdgeType[];
  /** The first day of the period, `YYYY-MM-DD` in local time; undefined: since the first visit. */
  from?: string;
  /** The last day of the period, included, `YYYY-MM-DD` in local time; undefined: up to now. */
  to?: string;
  /** The id of the one cluster shown, as the Map opens Explore (task 5.4); undefined: every cluster. */
  cluster?: string;
}

/** Filters as a change or an address gives them, any of them perhaps undefined: `normalFilters` makes them `ExploreFilters`. */
export type FiltersInput = { [K in keyof ExploreFilters]?: ExploreFilters[K] | undefined };

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Midnight at the start of the local day `day` (`YYYY-MM-DD`), in ms; undefined when it is no real day. */
export function dayStart(day: string): number | undefined {
  const match = DAY.exec(day);
  if (!match) return undefined;
  const [year, month, date] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const start = new Date(year, month - 1, date);
  // `new Date` rolls 2026-02-30 over into March: such a day is not one.
  if (start.getFullYear() !== year || start.getMonth() !== month - 1 || start.getDate() !== date) return undefined;
  return start.getTime();
}

/** The local day of `time`, as `YYYY-MM-DD`. */
export function dayOf(time: number): string {
  const date = new Date(time);
  return `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** What the worker must build for `filters`: only the period, the rest is the renderer's. */
export function buildFiltersOf(filters: ExploreFilters): GraphFilters {
  const result: GraphFilters = {};
  const from = filters.from === undefined ? undefined : dayStart(filters.from);
  const to = filters.to === undefined ? undefined : dayStart(filters.to);
  if (from !== undefined) result.from = from;
  // The last day is included: the build's `to` is exclusive, so it is the next day's midnight.
  if (to !== undefined) result.to = new Date(to).setDate(new Date(to).getDate() + 1);
  return result;
}

/** Whether `filters` limit the period. */
export function hasPeriod(filters: ExploreFilters): boolean {
  return filters.from !== undefined || filters.to !== undefined;
}

/** Whether any of site, topic, edge type or cluster hides something. */
export function hidesAny(filters: ExploreFilters): boolean {
  return filters.sites !== undefined || filters.topics !== undefined || filters.edges !== undefined || filters.cluster !== undefined;
}

/**
 * `selected` in the order of `all`, without repeats or strangers; undefined when it holds all of
 * `all`, which is the same as no filter, so that one state has one address.
 */
export function normalSet<T>(selected: readonly T[] | undefined, all: readonly T[]): T[] | undefined {
  if (selected === undefined) return undefined;
  const wanted = new Set(selected);
  const kept = all.filter((value) => wanted.has(value));
  return kept.length === all.length ? undefined : kept;
}

/** `selected` (undefined: all of `all`) with `value` let in or out. */
export function toggled<T>(selected: readonly T[] | undefined, all: readonly T[], value: T): T[] | undefined {
  const current = new Set(selected ?? all);
  if (current.has(value)) current.delete(value);
  else current.add(value);
  return normalSet([...current], all);
}

/** `filters` in their one form: sets in the interface's order, a full set as none, days that exist. */
export function normalFilters(filters: FiltersInput): ExploreFilters {
  const result: ExploreFilters = {};
  const sites = normalSet(filters.sites, SITE_IDS);
  const topics = normalSet(filters.topics, TOPIC_IDS);
  const edges = normalSet(filters.edges, EDGE_TYPES);
  if (sites) result.sites = sites;
  if (topics) result.topics = topics;
  if (edges) result.edges = edges;
  if (filters.from !== undefined && dayStart(filters.from) !== undefined) result.from = filters.from;
  if (filters.to !== undefined && dayStart(filters.to) !== undefined) result.to = filters.to;
  if (filters.cluster?.startsWith(CLUSTER_PREFIX) === true) result.cluster = filters.cluster;
  return result;
}

/** Which subjects and edges `filters` show, by index in `view.nodes` and in `view.edges`: 1 shown, 0 hidden. */
export interface Visibility {
  nodes: Uint8Array;
  edges: Uint8Array;
  shownNodes: number;
  shownEdges: number;
}

function nodePasses(sites: ReadonlySet<SiteId> | undefined, topics: ReadonlySet<PageTopic> | undefined, node: GraphView['nodes'][number]): boolean {
  return (sites === undefined || node.sites.some((site) => sites.has(site))) && (topics === undefined || topics.has(node.topic));
}

/**
 * Whether a subject is in the cluster `filters` limit the graph to: a cluster index, -1 for none,
 * so that every subject passes, or NaN for a cluster this graph does not have, so that none does.
 */
function clusterLimit(view: GraphView, filters: ExploreFilters): number {
  if (filters.cluster === undefined) return -1;
  const index = view.clusters.findIndex((cluster) => cluster.id === filters.cluster);
  return index < 0 ? Number.NaN : index;
}

const inCluster = (limit: number, node: GraphView['nodes'][number]): boolean => limit === -1 || node.cluster === limit;

const setOf = <T>(values: readonly T[] | undefined): ReadonlySet<T> | undefined => (values === undefined ? undefined : new Set(values));

/** The name of the cluster `filters` limit the graph to, if this graph has it. */
export function clusterName(view: GraphView | undefined, filters: ExploreFilters): string | undefined {
  return filters.cluster === undefined ? undefined : view?.clusters.find((cluster) => cluster.id === filters.cluster)?.name;
}

export function visibilityOf(view: GraphView, filters: ExploreFilters): Visibility {
  const sites = setOf(filters.sites);
  const topics = setOf(filters.topics);
  const types = setOf(filters.edges);
  const limit = clusterLimit(view, filters);
  const nodes = new Uint8Array(view.nodes.length);
  let shownNodes = 0;
  view.nodes.forEach((node, i) => {
    if (inCluster(limit, node) && nodePasses(sites, topics, node)) {
      nodes[i] = 1;
      shownNodes++;
    }
  });
  const { source, target, type } = view.edges;
  const edges = new Uint8Array(source.length);
  let shownEdges = 0;
  for (let e = 0; e < source.length; e++) {
    const kind = EDGE_TYPES[type[e] ?? -1];
    if (nodes[source[e] ?? -1] === 1 && nodes[target[e] ?? -1] === 1 && kind !== undefined && (types === undefined || types.has(kind))) {
      edges[e] = 1;
      shownEdges++;
    }
  }
  return { nodes, edges, shownNodes, shownEdges };
}

/** What each filter's choices hold, so that a choice says what picking it would show. */
export interface FilterCounts {
  /** Subjects of each topic among those the site filter lets in: the legend's counts. */
  topics: Map<PageTopic, number>;
  /** Subjects read on each site among those the topic filter lets in. */
  sites: Map<SiteId, number>;
  /** Edges of each type between the subjects shown. */
  edges: Map<EdgeType, number>;
}

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
}

const sum = (counts: Readonly<Record<string, number>>): number => Object.values(counts).reduce((total, n) => total + n, 0);

/**
 * "2,000 subjects · 8,123 connections"; "Showing 10,000 of 14,200 subjects · …" when the cap on
 * subjects applies; "Showing 120 of 2,000 subjects · 300 of 8,123 connections" when the filters
 * hide some (`shown`).
 */
export function summary(counts: GraphCounts, shown?: Pick<Visibility, 'shownNodes' | 'shownEdges'>): string {
  const edges = sum(counts.edgesShown);
  if (shown) {
    return `Showing ${shown.shownNodes.toLocaleString('en')} of ${plural(counts.shownSubjects, 'subject', 'subjects')} · ${shown.shownEdges.toLocaleString('en')} of ${plural(edges, 'connection', 'connections')}`;
  }
  const subjects =
    counts.shownSubjects < counts.subjects
      ? `Showing ${counts.shownSubjects.toLocaleString('en')} of ${plural(counts.subjects, 'subject', 'subjects')}`
      : plural(counts.shownSubjects, 'subject', 'subjects');
  return `${subjects} · ${plural(edges, 'connection', 'connections')}`;
}

/**
 * The build's caps in words, whenever they apply (BRIEF.md section 10). Said apart from the
 * summary, and whether or not the filters hide anything: a note that came and went with the
 * filters would move the graph under the owner's click, and make sigma resize every canvas.
 */
export function capsNote(counts: GraphCounts): string {
  const parts: string[] = [];
  if (counts.shownSubjects < counts.subjects) {
    parts.push(`The graph holds the ${counts.shownSubjects.toLocaleString('en')} most visited of ${plural(counts.subjects, 'subject', 'subjects')}.`);
  }
  const over = sum(counts.edgesOverCap);
  if (over > 0) {
    const shown = sum(counts.edgesShown);
    parts.push(`Only the ${shown.toLocaleString('en')} strongest of ${plural(shown + over, 'connection', 'connections')} are drawn.`);
  }
  return parts.join(' ');
}

export function filterCounts(view: GraphView, filters: ExploreFilters, visibility: Visibility): FilterCounts {
  const sites = setOf(filters.sites);
  const topics = setOf(filters.topics);
  const limit = clusterLimit(view, filters);
  const counts: FilterCounts = { topics: new Map(), sites: new Map(), edges: new Map() };
  for (const node of view.nodes) {
    if (!inCluster(limit, node)) continue;
    if (nodePasses(sites, undefined, node)) counts.topics.set(node.topic, (counts.topics.get(node.topic) ?? 0) + 1);
    if (nodePasses(undefined, topics, node)) for (const site of node.sites) counts.sites.set(site, (counts.sites.get(site) ?? 0) + 1);
  }
  const { source, target, type } = view.edges;
  for (let e = 0; e < source.length; e++) {
    const kind = EDGE_TYPES[type[e] ?? -1];
    if (kind !== undefined && visibility.nodes[source[e] ?? -1] === 1 && visibility.nodes[target[e] ?? -1] === 1) counts.edges.set(kind, (counts.edges.get(kind) ?? 0) + 1);
  }
  return counts;
}
