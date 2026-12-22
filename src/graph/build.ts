// The subject graph (BRIEF.md section 10): the archive and the filters in, subjects and typed
// edges out, each edge with its weight and the data its reason is told from (PLAN.md section 2,
// invariant 5). Pure and synchronous, for the graph worker: no browser API, no clock, no
// randomness. Every list is put in key order before it is read, and the result is sorted, so the
// same archive in any insertion order gives the same graph (invariant 6).
//
// Links are found by looking each link hash up in a map of title hashes, never by comparing pages
// in pairs: an archive of 15,000 pages would otherwise mean a hundred million comparisons.

import { withoutSiteName } from '../core/navigation';
import { normalLabel } from '../core/topics';
import type { Archive, Facts, Page, SiteId, VisitHow } from '../core/types';
import { displayedVisits, resolveKey } from '../core/visits';
import { GRAPH_PARAMS, type GraphParams } from './params';

// ---------------------------------------------------------------------------------------------
// What goes in and what comes out

export type EdgeType = 'trail' | 'link' | 'about' | 'shared';

/** The edge types, in the order ties between them are broken in. */
export const EDGE_TYPES: readonly EdgeType[] = ['trail', 'link', 'about', 'shared'];

/** What the build is limited to. Every field is optional: none means the whole archive. */
export interface GraphFilters {
  /** Only visits from this time on, in ms, inclusive. */
  from?: number;
  /** Only visits before this time, in ms, exclusive. */
  to?: number;
  /** Only pages of these sites. */
  sites?: readonly SiteId[];
  /** Only edges of these types. Pruning ranks only the edges that are left. */
  edgeTypes?: readonly EdgeType[];
}

/** A subject: the pages that share a Wikidata item, or one page that has none. */
export interface GraphNode {
  /** The `qid`, or the page key for a page without one: a key holds a `:`, an item id never does. */
  id: string;
  qid?: string;
  /** The title of its most visited page, as that page's site writes it when enrichment read it. */
  label: string;
  /** Its pages, by key: the most visited first, then in key order. */
  pages: string[];
  /** The sites of its pages, in code-unit order. */
  sites: SiteId[];
  /** Its visits within the period; with no period, each page's displayed count (`displayedVisits`). */
  visits: number;
  firstVisit: number;
  lastVisit: number;
}

/** "You went from A to B", `source` to `target`. */
export interface TrailReason {
  /** Visits to a page of B whose origin, as recorded, is a page of A. */
  times: number;
  /**
   * Visits to a page of B that came from a link with no recorded origin, where the most recent
   * page that links to it, visited within the window before, is a page of A: "probably".
   */
  inferred: number;
}

/** "A's article links to B". One way, `source` links to `target`; both ways, ends in id order. */
export interface LinkReason {
  both: boolean;
}

/** "An article of A is tagged with subject B": `source` is the article's subject. */
export interface AboutReason {
  /** B's Wikidata item, which the tag was matched to. */
  qid: string;
  /** Articles in the build that have that tag: the more there are, the less one says. */
  articles: number;
}

/** "A and B share uncommon tags". */
export interface SharedReason {
  /** The tags counted, normalised (`normalLabel`), in code-unit order. */
  tags: string[];
}

interface EdgeOf<T extends EdgeType, R> {
  type: T;
  /** Node ids. */
  source: string;
  target: string;
  weight: number;
  reason: R;
}

export type TrailEdge = EdgeOf<'trail', TrailReason>;
export type LinkEdge = EdgeOf<'link', LinkReason>;
export type AboutEdge = EdgeOf<'about', AboutReason>;
export type SharedEdge = EdgeOf<'shared', SharedReason>;
export type GraphEdge = TrailEdge | LinkEdge | AboutEdge | SharedEdge;

export type EdgeCounts = Record<EdgeType, number>;

/** What the build left out, and why, so that the interface can say so. */
export interface GraphCounts {
  /** Subjects the filters let in. */
  subjects: number;
  /** Subjects shown: `subjects` less those over the cap ("Showing 10,000 of 14,200 subjects"). */
  shownSubjects: number;
  /** Pages the filters let in that are not articles, which the graph leaves out (PLAN.md D3). */
  otherPages: number;
  /** Edges between the subjects the filters let in, of the types they let in. */
  edgesFound: EdgeCounts;
  /** Edges left out because one end is a subject over the cap. */
  edgesOfHiddenSubjects: EdgeCounts;
  /** `link` and `shared` edges that were not among the heaviest of either end. */
  edgesPruned: EdgeCounts;
  /** Edges left out by the cap on edges, the lightest first. */
  edgesOverCap: EdgeCounts;
  /** Edges in the result. */
  edgesShown: EdgeCounts;
}

export interface GraphBuild {
  /** In id order. */
  nodes: GraphNode[];
  /** By source id, then target id, then type in the order of `EDGE_TYPES`. */
  edges: GraphEdge[];
  counts: GraphCounts;
}

// ---------------------------------------------------------------------------------------------
// The build

/** A page that is part of the build, with its visits within the filters. */
interface PageEntry {
  page: Page;
  facts: Facts | undefined;
  visits: number;
  firstVisit: number;
  lastVisit: number;
}

/** A visit within the filters, its keys resolved through the aliases. */
interface SelectedVisit {
  page: string;
  time: number;
  from: string | undefined;
  how: VisitHow;
}

interface Selection {
  entries: Map<string, PageEntry>;
  otherPages: number;
  visits: SelectedVisit[];
}

/** A visit to a page of the build, by page index, as the trails read it. */
interface TrailVisit {
  page: number;
  time: number;
  /** The origin's page index; `NO_ORIGIN` when none was recorded; `ORIGIN_OUTSIDE` when it is not in the build. */
  origin: number;
  /** Whether it came from a link, so that an origin may be inferred when none was recorded. */
  followed: boolean;
}

const NO_ORIGIN = -1;
const ORIGIN_OUTSIDE = -2;

/** The ways of arriving that follow a link: the only visits whose origin is inferred. */
const FOLLOWED: ReadonlySet<VisitHow> = new Set<VisitHow>(['link', 'newtab']);

/** An edge as the build handles it: node indices, which are in id order, beside the edge itself. */
interface Draft {
  a: number;
  b: number;
  order: number;
  edge: GraphEdge;
}

function zeroCounts(): EdgeCounts {
  return { trail: 0, link: 0, about: 0, shared: 0 };
}

function countEdges(drafts: Iterable<Draft>): EdgeCounts {
  const counts = zeroCounts();
  for (const { edge } of drafts) counts[edge.type]++;
  return counts;
}

function minus(a: EdgeCounts, b: EdgeCounts): EdgeCounts {
  return { trail: a.trail - b.trail, link: a.link - b.link, about: a.about - b.about, shared: a.shared - b.shared };
}

function byCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Ties broken in one fixed order: heavier first, then by type, then by node indices. */
function heavierFirst(x: Draft, y: Draft): number {
  return y.edge.weight - x.edge.weight || x.order - y.order || x.a - y.a || x.b - y.b;
}

/**
 * The pages the filters let in, with their visits in the period, and the visits the trails read.
 * Without a period a page counts its displayed visits, version 1's count included; with one, only
 * the visits within it, and a page with none is left out.
 */
function selectPages(archive: Archive, filters: GraphFilters): Selection {
  const aliases = new Map(archive.aliases.map((alias) => [alias.alias, alias.key]));
  const resolve = (key: string): string => (aliases.has(key) ? resolveKey(key, aliases) : key);
  const sites = filters.sites === undefined ? undefined : new Set(filters.sites);
  const { from, to } = filters;
  const period = from !== undefined || to !== undefined;

  const all = new Map<string, PageEntry>();
  for (const page of archive.pages) {
    if (sites !== undefined && !sites.has(page.site)) continue;
    all.set(page.key, period
      ? { page, facts: undefined, visits: 0, firstVisit: Infinity, lastVisit: -Infinity }
      : { page, facts: undefined, visits: displayedVisits(page), firstVisit: page.firstVisit, lastVisit: page.lastVisit });
  }

  const visits: SelectedVisit[] = [];
  for (const visit of archive.visits) {
    if ((from !== undefined && visit.time < from) || (to !== undefined && visit.time >= to)) continue;
    const key = resolve(visit.page);
    const entry = all.get(key);
    if (entry === undefined) continue;
    if (period) {
      entry.visits++;
      entry.firstVisit = Math.min(entry.firstVisit, visit.time);
      entry.lastVisit = Math.max(entry.lastVisit, visit.time);
    }
    visits.push({ page: key, time: visit.time, from: visit.from === undefined ? undefined : resolve(visit.from), how: visit.how });
  }

  const entries = new Map<string, PageEntry>();
  let otherPages = 0;
  for (const [key, entry] of all) {
    if (period && entry.visits === 0) continue;
    if (entry.page.kind !== 'article') otherPages++;
    else entries.set(key, entry);
  }
  for (const facts of archive.facts) {
    const entry = entries.get(facts.key);
    if (entry !== undefined) entry.facts = facts;
  }
  return { entries, otherPages, visits };
}

/** The pages of each subject, and the subjects in id order. */
function groupSubjects(entries: readonly PageEntry[]): { ids: string[]; members: number[][]; pageNode: Int32Array } {
  const byId = new Map<string, number[]>();
  entries.forEach((entry, index) => {
    const id = entry.facts?.qid ?? entry.page.key;
    const list = byId.get(id);
    if (list === undefined) byId.set(id, [index]);
    else list.push(index);
  });
  const ids = [...byId.keys()].sort(byCodeUnits);
  const pageNode = new Int32Array(entries.length);
  const members = ids.map((id, node) => {
    const pages = byId.get(id) ?? [];
    // Most visited first; page indices are in key order, so equal counts stay in key order.
    pages.sort((x, y) => (entries[y]?.visits ?? 0) - (entries[x]?.visits ?? 0) || x - y);
    for (const page of pages) pageNode[page] = node;
    return pages;
  });
  return { ids, members, pageNode };
}

/**
 * A subject's name: the site's own title when enrichment read one; for a Wikipedia article, the
 * article's title in its key, since the tab's title may be a view of it (`Continuità uniforme:
 * differenze tra le versioni`, or a picture's caption in the media viewer); otherwise the tab's
 * title without the site's name. The Library names its pages the same way.
 */
export function subjectLabel({ page, facts }: { page: Page; facts: Pick<Facts, 'title'> | undefined }): string {
  if (facts?.title !== undefined) return facts.title;
  if (page.site === 'wikipedia' && page.kind === 'article') {
    const title = /^wiki:[^:]+:(.+)$/u.exec(page.key)?.[1];
    // An underscore in a Wikipedia title is a space.
    if (title !== undefined) return title.replaceAll('_', ' ');
  }
  return withoutSiteName(page.title, page.site);
}

function makeNode(id: string, pages: readonly PageEntry[]): GraphNode {
  const [main] = pages;
  const node: GraphNode = {
    id,
    label: main === undefined ? id : subjectLabel(main),
    pages: pages.map((entry) => entry.page.key),
    sites: [...new Set(pages.map((entry) => entry.page.site))].sort(byCodeUnits),
    visits: 0,
    firstVisit: Infinity,
    lastVisit: -Infinity,
  };
  const qid = main?.facts?.qid;
  if (qid !== undefined) node.qid = qid;
  for (const entry of pages) {
    node.visits += entry.visits;
    node.firstVisit = Math.min(node.firstVisit, entry.firstVisit);
    node.lastVisit = Math.max(node.lastVisit, entry.lastVisit);
  }
  return node;
}

/**
 * The pages of each title hash. A page of an encyclopedia links to dozens of others, few of them
 * in the archive, so on `large` some 700,000 hashes are looked up and most are not there. A `Map`
 * boxes and hashes every 53-bit number it is asked for; this table compares plain numbers, about
 * ten times as fast (decision 5.6).
 */
class HashOwners {
  private readonly mask: number;
  private readonly hashes: Float64Array;
  /** The pages of the hash in the same slot; undefined where the slot is free. */
  private readonly pages: (number[] | undefined)[];

  /** A table for at most `size` different hashes. */
  constructor(size: number) {
    // At most half full, so that a hash that is not there meets a free slot soon.
    let slots = 16;
    while (slots < size * 2) slots *= 2;
    this.mask = slots - 1;
    this.hashes = new Float64Array(slots);
    this.pages = new Array<number[] | undefined>(slots).fill(undefined);
  }

  /** The slot of `hash`, or the free one it would take: the next ones are tried in turn. */
  private slotOf(hash: number): number {
    // The low bits of a hash are as random as any; `|` and `&` read the low 32 of a larger number.
    let slot = hash & this.mask;
    while (this.pages[slot] !== undefined && this.hashes[slot] !== hash) slot = (slot + 1) & this.mask;
    return slot;
  }

  add(hash: number, page: number): void {
    const slot = this.slotOf(hash);
    const pages = this.pages[slot];
    if (pages === undefined) {
      this.hashes[slot] = hash;
      this.pages[slot] = [page];
    } else if (!pages.includes(page)) pages.push(page);
  }

  get(hash: number): readonly number[] | undefined {
    return this.pages[this.slotOf(hash)];
  }
}

/** Which page links to which, as `from * pageCount + to`, found through each page's title hashes. */
function pageLinks(entries: readonly PageEntry[]): Set<number> {
  let titles = 0;
  for (const entry of entries) titles += entry.facts?.titleHashes.length ?? 0;
  const owners = new HashOwners(titles);
  entries.forEach((entry, index) => {
    for (const hash of entry.facts?.titleHashes ?? []) owners.add(hash, index);
  });
  const links = new Set<number>();
  const count = entries.length;
  entries.forEach((entry, from) => {
    for (const hash of entry.facts?.linkHashes ?? []) {
      const pages = owners.get(hash);
      if (pages === undefined) continue;
      for (const to of pages) if (to !== from) links.add(from * count + to);
    }
  });
  return links;
}

/** The visits the trails read, by page index, in time order with ties in a fixed order. */
function trailVisits(visits: readonly SelectedVisit[], pageIndex: ReadonlyMap<string, number>): TrailVisit[] {
  const result: TrailVisit[] = [];
  for (const visit of visits) {
    const page = pageIndex.get(visit.page);
    if (page === undefined) continue;
    const origin = visit.from === undefined ? NO_ORIGIN : (pageIndex.get(visit.from) ?? ORIGIN_OUTSIDE);
    result.push({ page, time: visit.time, origin, followed: FOLLOWED.has(visit.how) });
  }
  return result.sort((x, y) => x.time - y.time || x.page - y.page || x.origin - y.origin || Number(x.followed) - Number(y.followed));
}

function trailEdges(visits: readonly TrailVisit[], links: ReadonlySet<number>, pageNode: Int32Array, ids: readonly string[], params: GraphParams): Draft[] {
  const pageCount = pageNode.length;
  const nodeCount = ids.length;
  const trips = new Map<number, TrailReason>();
  const add = (fromPage: number, toPage: number, inferred: boolean): void => {
    const a = pageNode[fromPage] ?? 0;
    const b = pageNode[toPage] ?? 0;
    if (a === b) return;
    const key = a * nodeCount + b;
    let reason = trips.get(key);
    if (reason === undefined) {
      reason = { times: 0, inferred: 0 };
      trips.set(key, reason);
    }
    if (inferred) reason.inferred++;
    else reason.times++;
  };
  visits.forEach((visit, index) => {
    if (visit.origin >= 0) {
      add(visit.origin, visit.page, false);
      return;
    }
    if (visit.origin !== NO_ORIGIN || !visit.followed) return;
    // The most recent page visited strictly before, within the window, that links to this one.
    const earliest = visit.time - params.inferWindowMs;
    for (let i = index - 1; i >= 0; i--) {
      const before = visits[i];
      if (before === undefined || before.time < earliest) break;
      if (before.time === visit.time || before.page === visit.page) continue;
      if (links.has(before.page * pageCount + visit.page)) {
        add(before.page, visit.page, true);
        break;
      }
    }
  });
  const drafts: Draft[] = [];
  for (const [key, reason] of trips) {
    const a = Math.floor(key / nodeCount);
    const b = key % nodeCount;
    // An inferred trip counts like a recorded one; an edge with no recorded trip is only probable.
    const weight = (1 + Math.log(reason.times + reason.inferred)) * (reason.times > 0 ? 1 : params.inferredFactor);
    drafts.push({ a, b, order: 0, edge: { type: 'trail', source: ids[a] ?? '', target: ids[b] ?? '', weight, reason } });
  }
  return drafts;
}

/**
 * One edge per pair of subjects one of whose pages links to a page of the other, divided by the
 * degrees of both ends inside the build, so that a page linked from everywhere weighs little.
 */
function linkEdges(links: ReadonlySet<number>, pageNode: Int32Array, ids: readonly string[], params: GraphParams): Draft[] {
  const pageCount = pageNode.length;
  const nodeCount = ids.length;
  // Bit 1: the lower index links to the higher; bit 2: the other way.
  const pairs = new Map<number, number>();
  for (const link of links) {
    const a = pageNode[Math.floor(link / pageCount)] ?? 0;
    const b = pageNode[link % pageCount] ?? 0;
    if (a === b) continue;
    const key = a < b ? a * nodeCount + b : b * nodeCount + a;
    pairs.set(key, (pairs.get(key) ?? 0) | (a < b ? 1 : 2));
  }
  const degree = new Int32Array(nodeCount);
  for (const key of pairs.keys()) {
    const lo = Math.floor(key / nodeCount);
    const hi = key % nodeCount;
    degree[lo] = (degree[lo] ?? 0) + 1;
    degree[hi] = (degree[hi] ?? 0) + 1;
  }
  const drafts: Draft[] = [];
  for (const [key, ways] of pairs) {
    const lo = Math.floor(key / nodeCount);
    const hi = key % nodeCount;
    const both = ways === 3;
    const [a, b] = ways === 2 ? [hi, lo] : [lo, hi];
    const weight = (both ? params.linkBothWays : params.linkOneWay) / Math.sqrt(Math.log(2 + (degree[lo] ?? 0)) * Math.log(2 + (degree[hi] ?? 0)));
    drafts.push({ a, b, order: 1, edge: { type: 'link', source: ids[a] ?? '', target: ids[b] ?? '', weight, reason: { both } } });
  }
  return drafts;
}

/** An article's subject to each subject in the build that one of its tags was matched to. */
function aboutEdges(entries: readonly PageEntry[], pageNode: Int32Array, ids: readonly string[], params: GraphParams): Draft[] {
  const nodeOfQid = new Map<string, number>();
  entries.forEach((entry, page) => {
    const qid = entry.facts?.qid;
    if (qid !== undefined) nodeOfQid.set(qid, pageNode[page] ?? 0);
  });
  const articles = new Map<string, number>();
  const conceptsOf = entries.map((entry) => [...new Set(entry.facts?.concepts ?? [])]);
  for (const concepts of conceptsOf) for (const qid of concepts) articles.set(qid, (articles.get(qid) ?? 0) + 1);
  const nodeCount = ids.length;
  const seen = new Set<number>();
  const drafts: Draft[] = [];
  conceptsOf.forEach((concepts, page) => {
    const a = pageNode[page] ?? 0;
    for (const qid of concepts) {
      const b = nodeOfQid.get(qid);
      if (b === undefined || b === a || seen.has(a * nodeCount + b)) continue;
      seen.add(a * nodeCount + b);
      const count = articles.get(qid) ?? 1;
      const weight = params.aboutWeight / Math.log(2 + count);
      drafts.push({ a, b, order: 2, edge: { type: 'about', source: ids[a] ?? '', target: ids[b] ?? '', weight, reason: { qid, articles: count } } });
    }
  });
  return drafts;
}

/**
 * Pairs of subjects that share uncommon tags. N and each tag's df count subjects with tags, not
 * pages: the pages of one subject would otherwise count its tags twice.
 */
function sharedEdges(entries: readonly PageEntry[], members: readonly (readonly number[])[], ids: readonly string[], params: GraphParams): Draft[] {
  const holders = new Map<string, number[]>();
  let tagged = 0;
  members.forEach((pages, node) => {
    const tags = new Set<string>();
    for (const page of pages) for (const tag of entries[page]?.facts?.tags ?? []) {
      const label = normalLabel(tag);
      if (label !== '') tags.add(label);
    }
    if (tags.size > 0) tagged++;
    for (const tag of tags) {
      const list = holders.get(tag);
      if (list === undefined) holders.set(tag, [node]);
      else list.push(node);
    }
  });
  if (tagged < 2) return [];
  const limit = Math.min(params.sharedMaxSubjects, params.sharedMaxShare * tagged);
  const nodeCount = ids.length;
  const shared = new Map<number, string[]>();
  // Tags in code-unit order, so that every pair lists its tags, and sums them, in one order.
  for (const tag of [...holders.keys()].sort(byCodeUnits)) {
    const nodes = holders.get(tag) ?? [];
    if (nodes.length < 2 || nodes.length > limit) continue;
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const key = (nodes[i] ?? 0) * nodeCount + (nodes[j] ?? 0);
        const list = shared.get(key);
        if (list === undefined) shared.set(key, [tag]);
        else list.push(tag);
      }
    }
  }
  const drafts: Draft[] = [];
  const logN = Math.log(tagged);
  for (const [key, tags] of shared) {
    let weight = 0;
    for (const tag of tags) weight += Math.log(tagged / (holders.get(tag)?.length ?? tagged)) / logN;
    if (weight < params.sharedMinWeight) continue;
    const a = Math.floor(key / nodeCount);
    const b = key % nodeCount;
    drafts.push({ a, b, order: 3, edge: { type: 'shared', source: ids[a] ?? '', target: ids[b] ?? '', weight, reason: { tags } } });
  }
  return drafts;
}

/**
 * Pruning: every `trail` and `about` edge stays; a `link` or `shared` edge stays if it is among
 * the `pruneKeep` heaviest `link` and `shared` edges of either end.
 */
function prune(drafts: readonly Draft[], nodeCount: number, keep: number): Draft[] {
  const incident: Draft[][] = Array.from({ length: nodeCount }, () => []);
  for (const draft of drafts) {
    if (draft.edge.type !== 'link' && draft.edge.type !== 'shared') continue;
    incident[draft.a]?.push(draft);
    incident[draft.b]?.push(draft);
  }
  const kept = new Set<Draft>();
  for (const list of incident) {
    // Ranked only where some are left out.
    if (list.length > keep) list.sort(heavierFirst).length = keep;
    for (const draft of list) kept.add(draft);
  }
  return drafts.filter((draft) => (draft.edge.type !== 'link' && draft.edge.type !== 'shared') || kept.has(draft));
}

/** Builds the subject graph of `archive` within `filters` (BRIEF.md section 10). */
export function buildGraph(archive: Archive, filters: GraphFilters = {}, params: GraphParams = GRAPH_PARAMS): GraphBuild {
  const { entries: byKey, otherPages, visits } = selectPages(archive, filters);
  const keys = [...byKey.keys()].sort(byCodeUnits);
  const entries = keys.map((key) => byKey.get(key)).filter((entry) => entry !== undefined);
  const pageIndex = new Map(keys.map((key, index) => [key, index]));

  const { ids, members, pageNode } = groupSubjects(entries);
  const nodes = ids.map((id, node) => makeNode(id, (members[node] ?? []).map((page) => entries[page]).filter((entry) => entry !== undefined)));

  // The cap on subjects: the most visited, then the most recently visited, then in id order.
  const ranked = nodes.map((_, index) => index).sort((x, y) => {
    const a = nodes[x];
    const b = nodes[y];
    if (a === undefined || b === undefined) return 0;
    return b.visits - a.visits || b.lastVisit - a.lastVisit || x - y;
  });
  const shown = new Uint8Array(nodes.length);
  for (const index of ranked.slice(0, params.maxNodes)) shown[index] = 1;

  const types = new Set(filters.edgeTypes ?? EDGE_TYPES);
  const links = pageLinks(entries);
  // `concat`, not `push(...)`: tens of thousands of arguments overflow the stack.
  const found: Draft[] = [
    types.has('trail') ? trailEdges(trailVisits(visits, pageIndex), links, pageNode, ids, params) : [],
    types.has('link') ? linkEdges(links, pageNode, ids, params) : [],
    types.has('about') ? aboutEdges(entries, pageNode, ids, params) : [],
    types.has('shared') ? sharedEdges(entries, members, ids, params) : [],
  ].flat();

  const visible = found.filter((draft) => shown[draft.a] === 1 && shown[draft.b] === 1);
  const pruned = prune(visible, nodes.length, params.pruneKeep);
  // Ranked only when the cap leaves some out: what is kept is put in its own order below.
  const capped = pruned.length > params.maxEdges ? [...pruned].sort(heavierFirst).slice(0, params.maxEdges) : pruned;
  capped.sort((x, y) => x.a - y.a || x.b - y.b || x.order - y.order);

  const edgesFound = countEdges(found);
  const edgesVisible = countEdges(visible);
  const edgesAfterPruning = countEdges(pruned);
  const edgesShown = countEdges(capped);
  const shownNodes = nodes.filter((_, index) => shown[index] === 1);
  return {
    nodes: shownNodes,
    edges: capped.map((draft) => draft.edge),
    counts: {
      subjects: nodes.length,
      shownSubjects: shownNodes.length,
      otherPages,
      edgesFound,
      edgesOfHiddenSubjects: minus(edgesFound, edgesVisible),
      edgesPruned: minus(edgesVisible, edgesAfterPruning),
      edgesOverCap: minus(edgesAfterPruning, edgesShown),
      edgesShown,
    },
  };
}
