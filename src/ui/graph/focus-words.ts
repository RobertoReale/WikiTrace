// What Focus says of the surroundings it shows (PLAN.md task 5.5): how many subjects are one and
// two steps away, and how many neighbours the limit hides. Pure: no DOM.

import type { FocusCounts, FocusSteps } from '../../graph/focus';
import { FOCUS_PARAMS } from '../../graph/params';

interface Counted {
  found: FocusCounts;
  shown: FocusCounts;
}

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
}

/** The subjects shown around the one in the centre, in words. */
export function focusSummary(focus: Counted, steps: FocusSteps): string {
  const one = `${plural(focus.shown.one, 'subject', 'subjects')} one step away`;
  return steps === 1 ? one : `${one} · ${focus.shown.two.toLocaleString('en')} two steps away`;
}

/** The neighbours the limit hides, in words; empty when it hides none. */
export function hiddenNote(focus: Counted, max = FOCUS_PARAMS.maxSubjects): string {
  const found = focus.found.one + focus.found.two;
  const shown = focus.shown.one + focus.shown.two;
  const hidden = found - shown;
  if (hidden <= 0) return '';
  return `${plural(hidden, 'more neighbour', 'more neighbours')}, with weaker connections, ${hidden === 1 ? 'is' : 'are'} hidden: Focus shows at most ${max.toLocaleString('en')} subjects, the strongest ${shown.toLocaleString('en')} of ${found.toLocaleString('en')} neighbours here.`;
}
