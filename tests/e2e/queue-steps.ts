// Steps for the queue's end-to-end test (queue.spec.ts): each asks the bench a question the real
// steps of tasks 3.2 to 3.4 will ask, and is done when the answer has the expected shape. They
// are not part of the extension's build, whose list of steps phase 3 fills.

import type { Job, Page } from '../../src/core/types';
import { read } from '../../src/db/index';
import type { JobOutcome, Step, StepContext } from '../../src/enrich/steps';

/** Batches of this many titles per request to Wikipedia, as `wiki-meta` will send 50. */
export const WIKI_BATCH = 5;

function outcomes(jobs: readonly Job[], outcome: JobOutcome): Map<string, JobOutcome> {
  return new Map(jobs.map((job) => [job.key, outcome]));
}

/** Titles of Wikipedia pages, from their keys (`wiki:<lang>:<title>`). */
function titleOf(job: Job): string {
  return job.key.split(':').slice(2).join(':');
}

const wikiMeta: Step = {
  step: 'wiki-meta',
  version: 1,
  batch: WIKI_BATCH,
  host: (page: Page) => (page.site === 'wikipedia' && page.lang !== undefined ? `${page.lang}.wikipedia.org` : undefined),
  async run(jobs, context: StepContext) {
    const host = jobs[0]?.host ?? '';
    const titles = jobs.map((job) => encodeURIComponent(titleOf(job))).join('|');
    const result = await context.request({ url: `https://${host}/w/api.php?action=query&format=json&formatversion=2&titles=${titles}` });
    if (result.kind !== 'ok') return outcomes(jobs, { kind: 'retry', reason: result.reason });
    const answer = JSON.parse(result.text) as { query?: { pages?: unknown[] } };
    return outcomes(jobs, Array.isArray(answer.query?.pages) ? { kind: 'done' } : { kind: 'retry', reason: 'No pages in the answer' });
  },
};

/** One page fetched by its address, done when it carries its `__NEXT_DATA__`. */
function nextDataPage(step: 'treccani' | 'ilpost', site: 'treccani' | 'ilpost', host: string): Step {
  return {
    step,
    version: 1,
    host: (page: Page) => (page.site === site ? host : undefined),
    async run(jobs, context) {
      const [job] = jobs;
      if (job === undefined) return new Map();
      const page = await read(context.db, ['pages'], (tx) => tx.objectStore('pages').get(job.key));
      if (page === undefined) return outcomes(jobs, { kind: 'failed', reason: 'The page is gone' });
      const result = await context.request({ url: page.url });
      if (result.kind !== 'ok') return outcomes(jobs, { kind: 'retry', reason: result.reason });
      return outcomes(jobs, result.text.includes('__NEXT_DATA__') ? { kind: 'done' } : { kind: 'retry', reason: 'No __NEXT_DATA__' });
    },
  };
}

export const TEST_STEPS: readonly Step[] = [
  wikiMeta,
  nextDataPage('treccani', 'treccani', 'www.treccani.it'),
  nextDataPage('ilpost', 'ilpost', 'www.ilpost.it'),
];
