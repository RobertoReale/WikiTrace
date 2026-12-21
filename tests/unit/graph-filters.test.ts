// Explore's filters and search (PLAN.md task 5.3), without a page: which subjects and edges each
// filter shows, alone and together, and what each choice counts (src/ui/graph/filters.ts); the
// filters in the address, with one address per state (src/ui/graph/address.ts); the period sent
// to the worker; and a search that ignores accents and capitals (src/ui/graph/search.ts).

import { describe, expect, it } from 'vitest';
import type { PageTopic } from '../../src/core/topics';
import type { SiteId } from '../../src/core/types';
import { EDGE_TYPES, type EdgeType } from '../../src/graph/build';
import { exploreHash, stateOfHash } from '../../src/ui/graph/address';
import { buildFiltersOf, capsNote, clusterName, dayOf, dayStart, filterCounts, hidesAny, normalFilters, summary, toggled, TOPIC_IDS, visibilityOf, type ExploreFilters } from '../../src/ui/graph/filters';
import { foldText, searchIndexOf, searchSubjects } from '../../src/ui/graph/search';
import { mapClusters } from '../../src/graph/map';
import type { GraphView, GraphViewCluster, GraphViewNode } from '../../src/worker/protocol';

function node(id: string, label: string, sites: SiteId[], topic: PageTopic, visits = 1, pages: string[] = [id]): GraphViewNode {
  // Il Post's two articles are the second cluster, the rest the first.
  return { id, label, pages, sites, visits, firstVisit: 0, lastVisit: 0, cluster: id.startsWith('ilpost:') ? 1 : 0, topic };
}

function cluster(id: string, name: string, size: number): GraphViewCluster {
  return { id, name, named: false, autoName: name, topic: 'science', colour: 'science', unconnected: false, size };
}

/** Five subjects on three sites and three topics, and one edge of each type plus a second link. */
const VIEW: GraphView = (() => {
  const nodes = [
    node('Q1', 'Entropìa', ['treccani', 'wikipedia'], 'science', 5, ['wiki:it:Entropia', 'wiki:en:Entropy', 'treccani:vocabolario/entropia']),
    node('Q2', 'Calore', ['wikipedia'], 'science', 3),
    node('Q3', 'Guerra dei trent\'anni', ['wikipedia'], 'history', 2),
    node('ilpost:a', 'Il caldo di luglio', ['ilpost'], 'society', 1),
    node('ilpost:b', 'Entropia e disordine', ['ilpost'], 'science', 1),
  ];
  const edges: [number, number, EdgeType][] = [
    [0, 1, 'trail'],
    [0, 1, 'link'],
    [1, 2, 'link'],
    [3, 0, 'about'],
    [3, 4, 'shared'],
  ];
  return {
    nodes,
    edges: {
      source: Uint32Array.from(edges, (e) => e[0]),
      target: Uint32Array.from(edges, (e) => e[1]),
      type: Uint8Array.from(edges, (e) => EDGE_TYPES.indexOf(e[2])),
      weight: Float32Array.from(edges, () => 1),
    },
    clusters: [cluster('cluster:Q1', 'Entropìa, Calore, Guerra dei trent\'anni', 3), cluster('cluster:ilpost:b', 'Entropia e disordine, Il caldo di luglio', 2)],
    map: mapClusters({ edges: [] }, { clusters: [] }),
    counts: {
      subjects: 5,
      shownSubjects: 5,
      otherPages: 0,
      edgesFound: { trail: 1, link: 2, about: 1, shared: 1 },
      edgesOfHiddenSubjects: { trail: 0, link: 0, about: 0, shared: 0 },
      edgesPruned: { trail: 0, link: 0, about: 0, shared: 0 },
      edgesOverCap: { trail: 0, link: 0, about: 0, shared: 0 },
      edgesShown: { trail: 1, link: 2, about: 1, shared: 1 },
    },
  };
})();

function shown(filters: ExploreFilters): { nodes: string[]; edges: number[] } {
  const visibility = visibilityOf(VIEW, filters);
  return {
    nodes: VIEW.nodes.filter((_, i) => visibility.nodes[i] === 1).map((n) => n.id),
    edges: [...visibility.edges].flatMap((v, e) => (v === 1 ? [e] : [])),
  };
}

describe('visibilityOf', () => {
  it('shows everything with no filter', () => {
    const visibility = visibilityOf(VIEW, {});
    expect(shown({})).toEqual({ nodes: ['Q1', 'Q2', 'Q3', 'ilpost:a', 'ilpost:b'], edges: [0, 1, 2, 3, 4] });
    expect([visibility.shownNodes, visibility.shownEdges]).toEqual([5, 5]);
  });

  it('shows a subject read on one of the sites let in, and only the edges between subjects shown', () => {
    expect(shown({ sites: ['treccani'] })).toEqual({ nodes: ['Q1'], edges: [] });
    expect(shown({ sites: ['wikipedia'] })).toEqual({ nodes: ['Q1', 'Q2', 'Q3'], edges: [0, 1, 2] });
    expect(shown({ sites: ['ilpost'] })).toEqual({ nodes: ['ilpost:a', 'ilpost:b'], edges: [4] });
  });

  it('shows the subjects of the topics let in', () => {
    expect(shown({ topics: ['science'] })).toEqual({ nodes: ['Q1', 'Q2', 'ilpost:b'], edges: [0, 1] });
    expect(shown({ topics: ['history', 'society'] })).toEqual({ nodes: ['Q3', 'ilpost:a'], edges: [] });
  });

  it('keeps every subject and shows only the edges of the types let in', () => {
    expect(shown({ edges: ['link'] })).toEqual({ nodes: ['Q1', 'Q2', 'Q3', 'ilpost:a', 'ilpost:b'], edges: [1, 2] });
    expect(shown({ edges: ['about', 'shared'] }).edges).toEqual([3, 4]);
  });

  it('combines the filters: a subject must pass each of them', () => {
    expect(shown({ sites: ['wikipedia'], topics: ['science'] })).toEqual({ nodes: ['Q1', 'Q2'], edges: [0, 1] });
    expect(shown({ sites: ['wikipedia'], topics: ['science'], edges: ['trail'] })).toEqual({ nodes: ['Q1', 'Q2'], edges: [0] });
    expect(shown({ sites: ['ilpost'], topics: ['science'] })).toEqual({ nodes: ['ilpost:b'], edges: [] });
  });

  it('hides everything when a filter lets nothing in', () => {
    expect(shown({ topics: [] })).toEqual({ nodes: [], edges: [] });
    expect(shown({ edges: [] }).edges).toEqual([]);
  });

  it('shows only the subjects of the cluster the Map opened it on, with the other filters', () => {
    expect(shown({ cluster: 'cluster:ilpost:b' })).toEqual({ nodes: ['ilpost:a', 'ilpost:b'], edges: [4] });
    expect(shown({ cluster: 'cluster:Q1' })).toEqual({ nodes: ['Q1', 'Q2', 'Q3'], edges: [0, 1, 2] });
    expect(shown({ cluster: 'cluster:Q1', topics: ['science'] })).toEqual({ nodes: ['Q1', 'Q2'], edges: [0, 1] });
    expect(clusterName(VIEW, { cluster: 'cluster:ilpost:b' })).toBe('Entropia e disordine, Il caldo di luglio');
    // The legend counts only what is in the cluster.
    const filters: ExploreFilters = { cluster: 'cluster:ilpost:b' };
    const counts = filterCounts(VIEW, filters, visibilityOf(VIEW, filters));
    expect([...counts.topics]).toEqual([['society', 1], ['science', 1]]);
    expect([...counts.sites]).toEqual([['ilpost', 2]]);
  });

  it('shows nothing for a cluster this graph does not have', () => {
    expect(shown({ cluster: 'cluster:gone' })).toEqual({ nodes: [], edges: [] });
    expect(clusterName(VIEW, { cluster: 'cluster:gone' })).toBeUndefined();
    expect(hidesAny({ cluster: 'cluster:gone' })).toBe(true);
  });
});

describe('filterCounts', () => {
  it('counts each topic within the sites let in, each site within the topics let in, and each type between the subjects shown', () => {
    const filters: ExploreFilters = { sites: ['wikipedia'], topics: ['science'] };
    const counts = filterCounts(VIEW, filters, visibilityOf(VIEW, filters));
    expect(Object.fromEntries(counts.topics)).toEqual({ science: 2, history: 1 });
    expect(Object.fromEntries(counts.sites)).toEqual({ treccani: 1, wikipedia: 2, ilpost: 1 });
    expect(Object.fromEntries(counts.edges)).toEqual({ trail: 1, link: 1 });
  });

  it('counts every subject with no filter', () => {
    const counts = filterCounts(VIEW, {}, visibilityOf(VIEW, {}));
    expect(Object.fromEntries(counts.topics)).toEqual({ science: 3, history: 1, society: 1 });
    expect(Object.fromEntries(counts.edges)).toEqual({ trail: 1, link: 2, about: 1, shared: 1 });
  });
});

describe('toggled and normalFilters', () => {
  it('turns a choice off from all, back on, and writes all as none', () => {
    const off = toggled(undefined, TOPIC_IDS, 'science');
    expect(off).toHaveLength(TOPIC_IDS.length - 1);
    expect(off).not.toContain('science');
    expect(toggled(off, TOPIC_IDS, 'science')).toBeUndefined();
    expect(toggled(['history'], TOPIC_IDS, 'history')).toEqual([]);
  });

  it('keeps sets in the interface\'s order, drops strangers and repeats, and days that do not exist', () => {
    expect(normalFilters({ sites: ['ilpost', 'wikipedia', 'ilpost', 'nowhere' as SiteId], edges: ['shared', 'trail'], from: '2026-02-30', to: '2026-03-31' })).toEqual({
      sites: ['wikipedia', 'ilpost'],
      edges: ['trail', 'shared'],
      to: '2026-03-31',
    });
  });
});

describe('the filters in the address', () => {
  it('writes each filter in Explore\'s query and reads it back', () => {
    const filters: ExploreFilters = { sites: ['wikipedia', 'treccani'], topics: ['science', 'history'], edges: ['trail', 'link'], from: '2026-01-01', to: '2026-03-31' };
    const hash = exploreHash({ subject: 'Q11', filters });
    expect(hash).toBe('#/explore?subject=Q11&site=wikipedia,treccani&topic=history,science&edge=trail,link&from=2026-01-01&to=2026-03-31');
    expect(stateOfHash(hash)).toEqual({ subject: 'Q11', filters: normalFilters(filters) });
  });

  it('tells a filter that lets nothing in from none, and reads all as none', () => {
    expect(exploreHash({ filters: { topics: [] } })).toBe('#/explore?topic=');
    expect(stateOfHash('#/explore?topic=')).toEqual({ filters: { topics: [] } });
    expect(stateOfHash('#/explore?edge=trail,link,about,shared')).toEqual({ filters: {} });
    expect(exploreHash({ filters: { edges: [...EDGE_TYPES] } })).toBe('#/explore');
  });

  it('drops what it cannot mean, and reads nothing from another tab', () => {
    expect(stateOfHash('#/explore?site=moon,ilpost&from=yesterday&topic=nonsense')).toEqual({ filters: { sites: ['ilpost'], topics: [] } });
    expect(stateOfHash('#/library?site=ilpost')).toEqual({ filters: {} });
    expect(stateOfHash('#/explore')).toEqual({ filters: {} });
  });

  it('writes the cluster the Map opened it on, and reads it back', () => {
    const hash = exploreHash({ filters: { cluster: 'cluster:wiki:it:Roma#2' } });
    expect(hash).toBe('#/explore?cluster=cluster%3Awiki%3Ait%3ARoma%232');
    expect(stateOfHash(hash)).toEqual({ filters: { cluster: 'cluster:wiki:it:Roma#2' } });
    // Only a cluster's id: a subject's is not one.
    expect(stateOfHash('#/explore?cluster=Q11')).toEqual({ filters: {} });
  });
});

describe('the period', () => {
  it('is sent to the worker from the first day\'s midnight to the midnight after the last day, in local time', () => {
    expect(buildFiltersOf({ from: '2026-01-01', to: '2026-03-31', topics: ['science'] })).toEqual({
      from: new Date(2026, 0, 1).getTime(),
      to: new Date(2026, 3, 1).getTime(),
    });
    expect(buildFiltersOf({ to: '2026-12-31' })).toEqual({ to: new Date(2027, 0, 1).getTime() });
    expect(buildFiltersOf({ sites: ['ilpost'] })).toEqual({});
  });

  it('reads and writes local days', () => {
    expect(dayStart('2026-03-05')).toBe(new Date(2026, 2, 5).getTime());
    expect(dayStart('2026-13-01')).toBeUndefined();
    expect(dayStart('5 March')).toBeUndefined();
    expect(dayOf(new Date(2026, 2, 5, 23, 59).getTime())).toBe('2026-03-05');
  });
});

describe('the summary and the caps in words', () => {
  const zero = { trail: 0, link: 0, about: 0, shared: 0 };
  const capped = { ...VIEW.counts, subjects: 14_200, shownSubjects: 10_000, edgesShown: { trail: 10_000, link: 30_000, about: 5000, shared: 15_000 }, edgesOverCap: { ...zero, link: 11_234 } };

  it('counts what is drawn, and says how much the filters hide', () => {
    expect(summary(VIEW.counts)).toBe('5 subjects · 5 connections');
    expect(summary(VIEW.counts, { shownNodes: 2, shownEdges: 1 })).toBe('Showing 2 of 5 subjects · 1 of 5 connections');
  });

  it('says in words when a cap applies, whether or not the filters hide anything', () => {
    expect(summary(capped)).toBe('Showing 10,000 of 14,200 subjects · 60,000 connections');
    expect(capsNote(capped)).toBe('The graph holds the 10,000 most visited of 14,200 subjects. Only the 60,000 strongest of 71,234 connections are drawn.');
    expect(capsNote({ ...capped, subjects: 10_000 })).toBe('Only the 60,000 strongest of 71,234 connections are drawn.');
  });

  it('says nothing when no cap applies', () => {
    expect(capsNote(VIEW.counts)).toBe('');
  });
});

describe('search', () => {
  const index = searchIndexOf(VIEW);
  const labels = (found: number[]): string[] => found.map((i) => VIEW.nodes[i]?.label ?? '');

  it('folds accents, capitals and underscores away', () => {
    expect(foldText('  Entropìa_Termodinamica ')).toBe('entropia termodinamica');
    expect(foldText('ÉCOLE')).toBe('ecole');
  });

  it('finds "entropia" typed without accents or capitals, the best match and the most visited first', () => {
    expect(labels(searchSubjects(VIEW, index, 'entropia', undefined).found)).toEqual(['Entropìa', 'Entropia e disordine']);
    expect(labels(searchSubjects(VIEW, index, 'ENTROPÌA', undefined).found)).toEqual(['Entropìa', 'Entropia e disordine']);
  });

  it('finds a subject by the title of one of its Wikipedia pages, and inside a name', () => {
    expect(labels(searchSubjects(VIEW, index, 'entropy', undefined).found)).toEqual(['Entropìa']);
    expect(labels(searchSubjects(VIEW, index, 'trent', undefined).found)).toEqual(['Guerra dei trent\'anni']);
    expect(labels(searchSubjects(VIEW, index, 'caldo', undefined).found)).toEqual(['Il caldo di luglio']);
  });

  it('finds only subjects shown, and counts the others', () => {
    const visibility = visibilityOf(VIEW, { sites: ['ilpost'] });
    expect(searchSubjects(VIEW, index, 'entropia', visibility.nodes)).toEqual({ found: [4], hidden: 1 });
    expect(searchSubjects(VIEW, index, '  ', undefined)).toEqual({ found: [], hidden: 0 });
  });
});
