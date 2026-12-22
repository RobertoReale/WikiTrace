// Live tracking (BRIEF.md section 7.1) as pure decisions: what an event in a tab records, and
// what the tab is left showing. `src/background/tracking.ts` feeds it the browser's events and
// keeps each tab's page in `storage.session`, so a stopped service worker loses nothing.
//
// The rules:
// - a page of a site that is not tracked, or paused, leaves the tab showing nothing: the next
//   visit has no `from`, because `from` must name a page the archive has;
// - a reload, or a step back or forward, moves the tab to the page and records no visit;
// - any other navigation is a visit; `from` is the page the tab showed when the transition is a
//   followed link or a form, and for a new tab the page its opener showed;
// - an in-page address change that keeps the key (a query, a section) is ignored; one that
//   changes it is a visit, except while its document is still loading: then a script is fixing
//   the address (MediaWiki does it after a redirect), and the visit begun by the load is
//   recorded at the new address too, with the same time and `from`, so the two collapse into
//   one visit when the redirect becomes an alias;
// - the title, which arrives later, is recorded on the visit of the page the tab still shows.

import { identifyPage, type PageIdentity } from './keys';
import type { Settings } from './settings';
import { matchSite, type CustomSite } from './sites';
import type { VisitHow } from './types';
import { cleanTitle, type VisitInput } from './visits';

/** What live tracking keeps of the page a tab shows, between events: plain JSON. */
export interface TabPage {
  /** The address the tab shows: the `from` of the next link followed in it. */
  url: string;
  /** Its page's key. */
  key: string;
  /** The browser's id of the document showing it. */
  document?: string;
  /** The document of its visit is not parsed yet (no `DOMContentLoaded`). */
  loading: boolean;
  /** The visit recorded when the tab came to the page; none after a reload or a step back. */
  visit?: VisitInput;
}

/** A navigation of a tab's main frame, as `webNavigation` reports it. */
export interface Navigation {
  url: string;
  /** Milliseconds since 1970. */
  time: number;
  /** `transitionType`. */
  transition: string;
  /** `transitionQualifiers`. */
  qualifiers: readonly string[];
  /** `documentId`. */
  document?: string;
  /** Reported by `onHistoryStateUpdated`: the address changed within the same document. */
  sameDocument: boolean;
}

/** What decides whether a page is recorded. */
export interface Tracking {
  settings: Settings;
  custom: readonly CustomSite[];
}

/** The outcome of an event in a tab. */
export interface Step {
  /** What the tab shows afterwards; null when it shows no page live tracking may keep. */
  page: TabPage | null;
  /** The visit to record. */
  visit?: VisitInput;
}

// Transitions whose `from` is the page the tab showed (BRIEF.md section 7.1).
const FOLLOWED = new Set(['link', 'form_submit']);
const TYPED = new Set(['typed', 'generated', 'keyword', 'keyword_generated']);

/** How a visit came about, from a `webNavigation` or `history` transition type. */
export function howOfTransition(transition: string): VisitHow {
  if (FOLLOWED.has(transition)) return 'link';
  if (TYPED.has(transition)) return 'typed';
  return 'other';
}

/**
 * The name of the switch that pauses a page's site: `wikipedia`, `treccani`, `ilpost`, or the
 * host of the custom site it belongs to.
 */
export function siteSwitch(identity: PageIdentity, url: string, custom: readonly CustomSite[] = []): string {
  if (identity.site !== 'custom') return identity.site;
  let host: string;
  try {
    host = new URL(url).host;
  } catch {
    return identity.site;
  }
  const match = matchSite(host, custom);
  return match?.site === 'custom' ? match.host : identity.site;
}

/** The page `url` shows, when it is one live tracking records now; otherwise null. */
export function trackedPage(url: unknown, tracking: Tracking): PageIdentity | null {
  if (tracking.settings.paused || typeof url !== 'string') return null;
  const identity = identifyPage(url, tracking.custom);
  if (identity === null) return null;
  return tracking.settings.pausedSites.includes(siteSwitch(identity, url, tracking.custom)) ? null : identity;
}

// The site's name after the title, as each site writes it: `Entropia - Wikipedia`.
const SITE_SUFFIX: Partial<Record<PageIdentity['site'], RegExp>> = {
  wikipedia: /\s[-–—|]\s+Wikip[eé]dia(?:, [^-–—|]+)?$/u,
  // Treccani also writes the section, once or more: `Plateau - Significato ed etimologia - Vocabolario`.
  treccani: /(?:\s[-–—|]\s+(?:Treccani|Enciclopedia|Vocabolario|Sinonimi e Contrari|Significato ed etimologia))+$/u,
  ilpost: /\s[-–—|]\s+Il Post$/u,
};

/** A stored title without the site's name after it, for titles kept before that was removed. */
export function withoutSiteName(title: string, site: PageIdentity['site']): string {
  const suffix = SITE_SUFFIX[site];
  return suffix === undefined ? title : (cleanTitle(title.replace(suffix, '')) ?? title);
}

/**
 * A tab's title as the page's own title: whitespace collapsed, the site's name after it
 * removed. None when nothing is left, or when it is the address itself, which Chromium shows
 * as the title of a page that has none.
 */
export function pageTitle(raw: unknown, identity: PageIdentity, url: string): string | undefined {
  const clean = cleanTitle(raw);
  if (clean === undefined || isAddress(clean, url)) return undefined;
  const suffix = SITE_SUFFIX[identity.site];
  return cleanTitle(suffix === undefined ? clean : clean.replace(suffix, ''));
}

// `it.wikipedia.org/wiki/Entropia`, with or without its scheme and `www.`.
function isAddress(title: string, url: string): boolean {
  let host: string;
  try {
    host = new URL(url).host.toLowerCase().replace(/^www\./, '');
  } catch {
    return false;
  }
  const text = title.toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/^www\./, '');
  return text === host || text.startsWith(`${host}/`);
}

/**
 * A navigation in a tab that shows `current`. `opener` is the address the opener showed, for
 * the first navigation of a tab opened from a link.
 */
export function navigate(current: TabPage | null, nav: Navigation, tracking: Tracking, opener?: string): Step {
  const identity = trackedPage(nav.url, tracking);
  if (identity === null) return { page: null };
  const located = (loading: boolean, visit?: VisitInput): TabPage => {
    const page: TabPage = { url: nav.url, key: identity.key, loading };
    if (nav.document !== undefined) page.document = nav.document;
    if (visit !== undefined) page.visit = visit;
    return page;
  };

  if (nav.transition === 'reload' || nav.qualifiers.includes('forward_back')) {
    return { page: located(false, current?.key === identity.key ? current.visit : undefined) };
  }
  if (nav.sameDocument) {
    if (current?.key === identity.key) return { page: current };
    if (current?.visit !== undefined && current.loading && nav.document !== undefined && current.document === nav.document) {
      const visit: VisitInput = { ...current.visit, url: nav.url };
      return { page: located(true, visit), visit };
    }
  }

  const visit: VisitInput = { url: nav.url, time: nav.time, how: howOfTransition(nav.transition), source: 'live' };
  if (opener !== undefined) {
    visit.fromUrl = opener;
    visit.how = 'newtab';
  } else if (current !== null && FOLLOWED.has(nav.transition)) {
    visit.fromUrl = current.url;
  }
  return { page: located(!nav.sameDocument, visit), visit };
}

/** The document of the tab's visit has been parsed; null when that changes nothing. */
export function parsed(current: TabPage | null, document: string | undefined): TabPage | null {
  if (current?.loading !== true || document === undefined || current.document !== document) return null;
  return { ...current, loading: false };
}

/**
 * The tab's title changed to `title` while it shows `url`: the visit that brought it to the
 * page, with the title. Null when there is nothing to record: no visit, another page, a title
 * that is no title or the one already recorded, tracking paused.
 */
export function retitle(current: TabPage | null, url: string | undefined, title: string, tracking: Tracking): Step | null {
  if (current?.visit === undefined || url === undefined) return null;
  const identity = trackedPage(url, tracking);
  if (identity?.key !== current.key) return null;
  const own = pageTitle(title, identity, url);
  if (own === undefined || own === current.visit.title) return null;
  const visit: VisitInput = { ...current.visit, title: own };
  return { page: { ...current, visit }, visit };
}
