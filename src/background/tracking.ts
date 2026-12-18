// Live tracking (BRIEF.md section 7.1): the browser's navigation events, turned into visits by
// `src/core/navigation.ts` and recorded through `recordVisits`. No content script: `webNavigation`
// reports every navigation, `tabs` the titles.
//
// The page each tab shows lives in `storage.session`, never only in memory: the browser stops the
// service worker whenever it is idle, and the next event starts a new one that must still know
// where a link was followed from. Events are handled one at a time, in the order they arrived,
// because each reads what the one before it wrote.

import { identifyPage } from '../core/keys';
import { navigate, parsed, retitle, type Navigation, type TabPage, type Tracking } from '../core/navigation';
import { DEFAULT_SETTINGS } from '../core/settings';
import type { CustomSite } from '../core/sites';
import type { VisitInput } from '../core/visits';
import { openArchive, type ArchiveDb } from '../db/index';
import { recordVisits } from '../db/record';
import { loadSettings } from '../db/settings';

/** The part of `chrome.storage.session` the tracker uses. */
export interface SessionArea {
  get(keys: string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string[]): Promise<void>;
}

export interface TrackerOptions {
  session: SessionArea;
  /** Whether the tab is in an incognito window; null when that cannot be known (the tab is gone). */
  incognito(tabId: number): Promise<boolean | null>;
  archive(): Promise<ArchiveDb>;
  /** The owner's added sites, passed until task 6.3 stores them. */
  custom?: readonly CustomSite[];
  onError?(error: unknown): void;
}

/** A main-frame or subframe navigation, as `onCommitted` and `onHistoryStateUpdated` report it. */
export interface CommitDetails {
  tabId: number;
  frameId: number;
  url: string;
  timeStamp: number;
  transitionType: string;
  transitionQualifiers: readonly string[];
  documentId?: string;
}

export interface FrameDetails {
  tabId: number;
  frameId: number;
  documentId?: string;
}

export interface TargetDetails {
  sourceTabId: number;
  tabId: number;
}

export interface TabDetails {
  url?: string | undefined;
  incognito: boolean;
}

const tabKey = (tabId: number): string => `tab:${String(tabId)}`;
// The page a tab opened from a link came from, until the tab's first navigation uses it.
const openerKey = (tabId: number): string => `opener:${String(tabId)}`;

function isTabPage(value: unknown): value is TabPage {
  if (typeof value !== 'object' || value === null) return false;
  const page = value as Partial<Record<keyof TabPage, unknown>>;
  return typeof page.url === 'string' && typeof page.key === 'string' && typeof page.loading === 'boolean';
}

export class Tracker {
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly options: TrackerOptions) {}

  /** Resolves once every event received so far has been handled. */
  idle(): Promise<void> {
    return this.queue;
  }

  committed(details: CommitDetails): void {
    if (details.frameId === 0) this.enqueue(() => this.navigation(details, false));
  }

  historyStateUpdated(details: CommitDetails): void {
    if (details.frameId === 0) this.enqueue(() => this.navigation(details, true));
  }

  domContentLoaded(details: FrameDetails): void {
    if (details.frameId !== 0) return;
    this.enqueue(async () => {
      const page = parsed(await this.page(details.tabId), details.documentId);
      if (page !== null) await this.options.session.set({ [tabKey(details.tabId)]: page });
    });
  }

  createdNavigationTarget(details: TargetDetails): void {
    this.enqueue(async () => {
      const source = await this.page(details.sourceTabId);
      if (source !== null) await this.options.session.set({ [openerKey(details.tabId)]: source.url });
    });
  }

  titleChanged(tabId: number, title: string, tab: TabDetails): void {
    if (tab.incognito) return;
    this.enqueue(async () => {
      const current = await this.page(tabId);
      if (current?.visit === undefined) return;
      const step = retitle(current, tab.url, title, await this.tracking());
      if (step === null) return;
      await this.apply(tabId, step.page, step.visit);
    });
  }

  tabRemoved(tabId: number): void {
    this.enqueue(() => this.options.session.remove([tabKey(tabId), openerKey(tabId)]));
  }

  /** The browser swapped a tab for another (a prerendered page shown): it shows the same page. */
  tabReplaced(addedTabId: number, removedTabId: number): void {
    this.enqueue(async () => {
      const page = await this.page(removedTabId);
      await this.options.session.remove([tabKey(removedTabId), openerKey(removedTabId)]);
      if (page !== null) await this.options.session.set({ [tabKey(addedTabId)]: page });
    });
  }

  private enqueue(task: () => Promise<void>): void {
    this.queue = this.queue.then(task).catch((error: unknown) => {
      if (this.options.onError) this.options.onError(error);
      else console.error('WikiTrace: live tracking failed', error);
    });
  }

  private async navigation(details: CommitDetails, sameDocument: boolean): Promise<void> {
    const { tabId } = details;
    const custom = this.options.custom ?? [];
    const stored = await this.options.session.get([tabKey(tabId), openerKey(tabId)]);
    const shown = stored[tabKey(tabId)];
    const current = isTabPage(shown) ? shown : null;
    const opener = stored[openerKey(tabId)];
    // A tab opened from a link keeps its opener until it reaches a real address: window.open()
    // shows about:blank first.
    const usesOpener = !sameDocument && typeof opener === 'string' && !details.url.startsWith('about:');

    const nav: Navigation = {
      url: details.url,
      time: Math.round(details.timeStamp),
      transition: details.transitionType,
      qualifiers: details.transitionQualifiers,
      sameDocument,
    };
    if (details.documentId !== undefined) nav.document = details.documentId;

    let page: TabPage | null = null;
    let visit: VisitInput | undefined;
    // Nothing of an incognito window is kept, even when the owner allows the extension there.
    // A page of no tracked site needs neither check: the tab then shows nothing.
    if (identifyPage(details.url, custom) !== null && (await this.options.incognito(tabId)) === false) {
      ({ page, visit } = navigate(current, nav, await this.tracking(), usesOpener ? opener : undefined));
    }
    if (usesOpener) await this.options.session.remove([openerKey(tabId)]);
    await this.apply(tabId, page, visit, current);
  }

  // Records the visit first: if the worker stops in between, the tab still shows the page before,
  // which loses no visit.
  private async apply(tabId: number, page: TabPage | null, visit: VisitInput | undefined, before?: TabPage | null): Promise<void> {
    if (visit !== undefined) await recordVisits(await this.options.archive(), [visit], { custom: this.options.custom ?? [] });
    if (page === null) {
      if (before !== null) await this.options.session.remove([tabKey(tabId)]);
    } else if (page !== before) {
      await this.options.session.set({ [tabKey(tabId)]: page });
    }
  }

  private async page(tabId: number): Promise<TabPage | null> {
    const key = tabKey(tabId);
    const value = (await this.options.session.get([key]))[key];
    return isTabPage(value) ? value : null;
  }

  private async tracking(): Promise<Tracking> {
    const custom = this.options.custom ?? [];
    try {
      return { settings: await loadSettings(await this.options.archive()), custom };
    } catch (error) {
      // Unreadable settings must not record what the owner may have paused.
      this.options.onError?.(error);
      return { settings: { ...DEFAULT_SETTINGS, paused: true }, custom };
    }
  }
}

/**
 * Starts live tracking in the service worker. Call it at the top level of the worker's script, on
 * every start: Chrome delivers the event that woke a stopped worker only to listeners added in
 * the script's first run.
 */
export function startTracking(): Tracker {
  let opening: Promise<ArchiveDb> | undefined;
  const archive = (): Promise<ArchiveDb> => {
    opening ??= openArchive({
      onClose: () => {
        opening = undefined;
      },
    }).catch((error: unknown) => {
      opening = undefined;
      throw error;
    });
    return opening;
  };
  const tracker = new Tracker({
    session: chrome.storage.session,
    archive,
    incognito: async (tabId) => {
      try {
        return (await chrome.tabs.get(tabId)).incognito;
      } catch {
        return null;
      }
    },
  });
  chrome.webNavigation.onCommitted.addListener((details) => {
    tracker.committed(details);
  });
  chrome.webNavigation.onHistoryStateUpdated.addListener((details) => {
    tracker.historyStateUpdated(details);
  });
  chrome.webNavigation.onDOMContentLoaded.addListener((details) => {
    tracker.domContentLoaded(details);
  });
  chrome.webNavigation.onCreatedNavigationTarget.addListener((details) => {
    tracker.createdNavigationTarget(details);
  });
  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (change.title !== undefined) tracker.titleChanged(tabId, change.title, tab);
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    tracker.tabRemoved(tabId);
  });
  chrome.tabs.onReplaced.addListener((addedTabId, removedTabId) => {
    tracker.tabReplaced(addedTabId, removedTabId);
  });
  return tracker;
}
