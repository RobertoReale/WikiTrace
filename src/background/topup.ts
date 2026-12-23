// When the service worker runs the top-up (src/import/topup.ts): at browser start and once a day,
// through `chrome.alarms`, which wakes a stopped worker. Everything the top-up needs to go on is
// in the archive, so a worker stopped in the middle loses at most the slice being written.

import { openArchive } from '../db/index';
import { topUp } from '../import/topup';
import { browserHistory } from './optional';

/** The daily alarm. */
export const TOP_UP_ALARM = 'top-up';
const DAY_IN_MINUTES = 24 * 60;

let running: Promise<void> | undefined;
/** How many times a top-up was asked for. */
let asked = 0;

async function once(): Promise<void> {
  const db = await openArchive();
  try {
    await topUp(browserHistory(), db);
  } finally {
    db.close();
  }
}

/**
 * Runs the top-up. Asked again while it runs, it runs once more after, so that what was visited
 * after it read history comes in too.
 */
export function runTopUp(): Promise<void> {
  asked++;
  if (running !== undefined) return running;
  const current = (async () => {
    let seen: number;
    do {
      seen = asked;
      try {
        await once();
      } catch (error) {
        console.error('WikiTrace: the top-up from Chrome’s history failed', error);
      }
    } while (asked !== seen);
  })().finally(() => {
    running = undefined;
  });
  running = current;
  return current;
}

/** Adds the top-up's listeners; called synchronously on every start of the service worker. */
export function startTopUp(): void {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === TOP_UP_ALARM) void runTopUp();
  });
  chrome.runtime.onStartup.addListener(() => {
    void runTopUp();
  });
  // Alarms usually outlive a browser restart, but not every update of the extension.
  void (async () => {
    try {
      if ((await chrome.alarms.get(TOP_UP_ALARM)) === undefined) {
        await chrome.alarms.create(TOP_UP_ALARM, { delayInMinutes: DAY_IN_MINUTES, periodInMinutes: DAY_IN_MINUTES });
      }
    } catch (error) {
      console.error('WikiTrace: scheduling the top-up failed', error);
    }
  })();
}
