// What the popup says about the tab it was opened over (BRIEF.md section 11, PLAN.md task 6.3),
// as pure decisions on the tab's address and what decides tracking, so they are tested in Node.
// `load.ts` reads the archive for a tracked page; `popup.tsx` shows the result.

import { identifyPage, type PageIdentity } from '../../core/keys';
import { siteSwitch, type Tracking } from '../../core/navigation';
import { customSiteHost, DEFAULT_SITES } from '../../core/sites';

/** What the tab shows, as far as recording goes. */
export type TabState =
  /** Not a web page: a browser page, the extension's own, a file, a blank tab. */
  | { kind: 'browser' }
  /**
   * A web page of no tracked site. `host` is what "Track this site" would add; null when no site
   * can be added for it (an address of a default site's host that is not a page of it, such as
   * the Wikipedia portal).
   */
  | { kind: 'untracked'; host: string | null }
  /** A page of a tracked site. */
  | {
      kind: 'tracked';
      identity: PageIdentity;
      /** The switch that pauses its site, as `siteSwitch` names it. */
      site: string;
      /** The site as the interface names it. */
      siteName: string;
      /** Why nothing is recorded now, if it is not: everything paused, or its site. */
      paused: 'all' | 'site' | null;
    };

/** A site's switch as the interface names it: the registry's name, or a custom site's host. */
export function siteName(site: string): string {
  return DEFAULT_SITES.find((entry) => entry.id === site)?.name ?? site;
}

export function tabState(url: string | undefined, tracking: Tracking): TabState {
  if (url === undefined || !/^https?:\/\//i.test(url)) return { kind: 'browser' };
  const identity = identifyPage(url, tracking.custom);
  if (identity === null) return { kind: 'untracked', host: customSiteHost(url) };
  const site = siteSwitch(identity, url, tracking.custom);
  const paused = tracking.settings.paused ? 'all' : tracking.settings.pausedSites.includes(site) ? 'site' : null;
  return { kind: 'tracked', identity, site, siteName: siteName(site), paused };
}
