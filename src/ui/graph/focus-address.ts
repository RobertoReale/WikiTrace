// Focus's state in the address (PLAN.md task 5.5), apart from Explore's in `address.ts`, which
// re-exports it: the popup links to Focus without Explore's filters and the graph's libraries
// they import.

import type { FocusSteps } from '../../graph/focus';
import { hrefOf } from '../router';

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
