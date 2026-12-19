// The steps of enrichment (BRIEF.md section 8) as the queue sees them (src/background/queue.ts):
// which pages a step applies to, which host it asks, how many pages one request serves, and the
// work itself. Each later task of phase 3 adds its step to STEPS.

import type { Job, JobStep, Page } from '../core/types';
import type { ArchiveDb } from '../db/index';
import { concept } from './concepts';
import type { EnrichRequest, HttpResult } from './http';
import { ilPost } from './ilpost';
import type { TabPage } from './tab-page';
import { topicFallback } from './topic-fallback';
import { treccani } from './treccani';
import { wikiLinks, wikiMeta } from './wikipedia';

/** What became of one job. */
export type JobOutcome =
  /** Finished: whatever it learnt is saved. */
  | { kind: 'done' }
  /**
   * The step saved the job's state itself, in the transaction that saved what it learnt: marked
   * done, or left waiting to run again at no cost. The queue leaves the job as it finds it,
   * queued again since included.
   */
  | { kind: 'saved' }
  /** Worth trying again later; counts as one of its attempts. */
  | { kind: 'retry'; reason: string }
  /** Nothing to gain from trying again until the owner asks. */
  | { kind: 'failed'; reason: string };

export interface StepContext {
  db: ArchiveDb;
  /**
   * Sends a request to the lane's host once its spacing has passed. A host that asks to slow
   * down (429 or 503) ends the run: the queue puts its jobs back and waits as long as it said.
   */
  request(request: EnrichRequest): Promise<Exclude<HttpResult, { kind: 'throttled' }>>;
  /** Aborted when lookups are turned off or the worker's slice is cut short. */
  signal: AbortSignal;
  now(): number;
  /**
   * The page of `key` as an open tab shows it (`tabs.ts`), so that it need not be fetched; left
   * out where there are no tabs, as in unit tests.
   */
  readTab?(key: string): Promise<TabPage | undefined>;
}

export interface Step {
  step: JobStep;
  /** Raised when the step learns more: jobs it finished at an older version are queued again. */
  version: number;
  /**
   * The host the step asks for this page, or undefined when the step does not apply to it. Only
   * pages the owner visited are ever asked about (PLAN.md section 2, invariant 9).
   */
  host(page: Page): string | undefined;
  /** How many jobs of one host one run may take; 1 when left out. */
  batch?: number;
  /**
   * Runs jobs of one host. Must be idempotent: a worker stopped after the work and before the
   * queue saved the outcome runs it again. A job missing from the result is tried again later.
   */
  run(jobs: readonly Job[], context: StepContext): Promise<ReadonlyMap<string, JobOutcome>>;
}

/** The steps the queue runs; each task of phase 3 adds its own. */
export const STEPS: readonly Step[] = [wikiMeta, wikiLinks, treccani, ilPost, concept, topicFallback];
