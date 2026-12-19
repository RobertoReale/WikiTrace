// Stops the extension's service worker as the browser does when it is idle, for the tests that
// check nothing that matters lives only in its memory (PLAN.md section 2, invariant 3).

import type { BrowserContext, CDPSession, Page } from '@playwright/test';
import { expect } from './harness';

/**
 * The extension's service worker as DevTools sees it: stopped on demand, as the browser stops it
 * when idle, which drops everything in its memory. Playwright's `Worker` does not notice a
 * stop or the restart that follows, so the state comes from DevTools' own reports.
 */
export class ServiceWorkerControl {
  private version = '';
  private status = '';
  /** How many times it has been seen starting. */
  private starts = 0;
  /** How many times it has been seen stopped, and how many starts it had seen by the last time. */
  private stops = 0;
  private startsAtStop = 0;

  private constructor(private readonly cdp: CDPSession) {}

  static async attach(context: BrowserContext, page: Page, extensionId: string): Promise<ServiceWorkerControl> {
    const control = new ServiceWorkerControl(await context.newCDPSession(page));
    control.cdp.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
      for (const version of versions) {
        if (version.scriptURL !== `chrome-extension://${extensionId}/background.js`) continue;
        control.version = version.versionId;
        if (version.runningStatus === 'starting' && control.status !== 'starting') control.starts++;
        if (version.runningStatus === 'stopped' && control.status !== 'stopped') {
          control.stops++;
          control.startsAtStop = control.starts;
        }
        control.status = version.runningStatus;
      }
    });
    await control.cdp.send('ServiceWorker.enable');
    await expect.poll(() => control.status).toBe('running');
    return control;
  }

  /**
   * Stops the worker and waits until DevTools reports it stopped; resolves with the number of
   * starts seen by then, for `restarted`. An event already on its way, such as the `complete`
   * status of a page just loaded, may start it again a few milliseconds later, before the test
   * acts: so the stop is read from the reports, not from the status at the time of asking. The
   * worker that then handles the test's navigation is still one started after the stop, with
   * nothing of the stopped one's memory, whichever event started it.
   */
  async stop(): Promise<number> {
    // Already stopped: no request, and no new report to wait for.
    if (this.status === 'stopped') return this.starts;
    const stopsBefore = this.stops;
    await this.cdp.send('ServiceWorker.stopWorker', { versionId: this.version });
    await expect.poll(() => this.stops).toBeGreaterThan(stopsBefore);
    return this.startsAtStop;
  }

  /** Waits until a worker started after the stop that returned `startsBefore` is running. */
  async restarted(startsBefore: number): Promise<void> {
    await expect.poll(() => this.starts).toBeGreaterThan(startsBefore);
    await expect.poll(() => this.status).toBe('running');
  }
}
