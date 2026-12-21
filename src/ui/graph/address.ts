// Explore's state lives in the address, so that a reload or a link brings it back and Back leaves
// the tab as it was: the chosen subject (PLAN.md task 5.2), the filters (task 5.3) and the cluster
// the Map opened it on (task 5.4), as in
// `#/explore?subject=Q11&site=wikipedia,treccani&topic=science&edge=trail,link&from=2026-01-01&to=2026-03-31&cluster=cluster:Q11`.
//
// A filter missing from the address lets everything in; one present but empty lets nothing in
// (`topic=` after every topic was clicked off). Values the address cannot mean are dropped, and
// a filter that lets everything in is written as none, so that one state has one address.
//
// Focus's state is there too (PLAN.md task 5.5): its subject and steps, as in
// `#/focus?subject=Q11&steps=1`.

import type { PageTopic } from '../../core/topics';
import type { SiteId } from '../../core/types';
import type { EdgeType } from '../../graph/build';
import type { FocusSteps } from '../../graph/focus';
import { hrefOf } from '../router';
import { normalFilters, type ExploreFilters } from './filters';

export interface ExploreState {
  subject?: string | undefined;
  filters: ExploreFilters;
}

function listOf(params: URLSearchParams, name: string): string[] | undefined {
  const value = params.get(name);
  if (value === null) return undefined;
  return value === '' ? [] : value.split(',');
}

/** The state a hash names; nothing chosen and nothing filtered when it is not Explore's. */
export function stateOfHash(hash: string): ExploreState {
  const match = /^#\/explore(?:\?(.*))?$/.exec(hash);
  if (!match) return { filters: {} };
  const params = new URLSearchParams(match[1] ?? '');
  const state: ExploreState = {
    filters: normalFilters({
      // Unknown names are dropped by `normalFilters`, which keeps only the known ones.
      sites: listOf(params, 'site') as SiteId[] | undefined,
      topics: listOf(params, 'topic') as PageTopic[] | undefined,
      edges: listOf(params, 'edge') as EdgeType[] | undefined,
      from: params.get('from') ?? undefined,
      to: params.get('to') ?? undefined,
      cluster: params.get('cluster') ?? undefined,
    }),
  };
  const subject = params.get('subject');
  if (subject !== null && subject !== '') state.subject = subject;
  return state;
}

/** The subject a hash names, if it is Explore's and names one. */
export function subjectOfHash(hash: string): string | undefined {
  return stateOfHash(hash).subject;
}

/** Explore's hash for `state`. */
export function exploreHash(state: ExploreState): string {
  const params = new URLSearchParams();
  if (state.subject !== undefined) params.set('subject', state.subject);
  const filters = normalFilters(state.filters);
  if (filters.sites) params.set('site', filters.sites.join(','));
  if (filters.topics) params.set('topic', filters.topics.join(','));
  if (filters.edges) params.set('edge', filters.edges.join(','));
  if (filters.from !== undefined) params.set('from', filters.from);
  if (filters.to !== undefined) params.set('to', filters.to);
  if (filters.cluster !== undefined) params.set('cluster', filters.cluster);
  const query = params.toString().replaceAll('%2C', ',');
  return query === '' ? hrefOf('explore') : `${hrefOf('explore')}?${query}`;
}

/**
 * Focus's state (PLAN.md task 5.5): the subject in the centre and how far around it, as in
 * `#/focus?subject=Q11&steps=1`. Two steps, the default, are written as none.
 */
export interface FocusState {
  subject?: string | undefined;
  steps: FocusSteps;
}

/** The steps Focus reaches when the address does not say. */
export const DEFAULT_STEPS: FocusSteps = 2;

/** The state a hash names; no subject and the default steps when it is not Focus's. */
export function focusStateOfHash(hash: string): FocusState {
  const match = /^#\/focus(?:\?(.*))?$/.exec(hash);
  if (!match) return { steps: DEFAULT_STEPS };
  const params = new URLSearchParams(match[1] ?? '');
  const state: FocusState = { steps: params.get('steps') === '1' ? 1 : DEFAULT_STEPS };
  const subject = params.get('subject');
  if (subject !== null && subject !== '') state.subject = subject;
  return state;
}

/** Focus's hash for `state`: the address the panel, the Library and the popup open Focus with. */
export function focusHash(state: FocusState): string {
  const params = new URLSearchParams();
  if (state.subject !== undefined) params.set('subject', state.subject);
  if (state.steps !== DEFAULT_STEPS) params.set('steps', String(state.steps));
  const query = params.toString();
  return query === '' ? hrefOf('focus') : `${hrefOf('focus')}?${query}`;
}
