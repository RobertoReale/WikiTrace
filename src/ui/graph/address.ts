// The subject chosen in Explore lives in the address (`#/explore?subject=Q11`), so that a reload
// or a link reopens its panel and Back leaves the tab as it was (PLAN.md task 5.2). Task 5.3 adds
// the filters to the same query.

import { hrefOf } from '../router';

/** The subject a hash names, if it is Explore's and names one. */
export function subjectOfHash(hash: string): string | undefined {
  const match = /^#\/explore\?(.*)$/.exec(hash);
  if (!match) return undefined;
  const subject = new URLSearchParams(match[1]).get('subject');
  return subject === null || subject === '' ? undefined : subject;
}

/** Explore's hash with `subject` chosen, or none. */
export function exploreHash(subject: string | undefined): string {
  return subject === undefined ? hrefOf('explore') : `${hrefOf('explore')}?${new URLSearchParams({ subject }).toString()}`;
}
