// What the toolbar button shows for a tab (BRIEF.md section 2: the revisit icon, the badge and
// the visit count are kept from version 1). Pure: the service worker draws it
// (`src/background/toolbar.ts`).

/** How long the badge of a first visit stays, in milliseconds. */
export const FIRST_VISIT_BADGE_MS = 2_000;

export interface ToolbarState {
  /** The page was read before: the revisit icon. */
  revisit: boolean;
  /** The badge's text; empty for none. */
  badge: string;
  /** Milliseconds after which the badge goes; absent when it stays while the tab shows the page. */
  badgeFor?: number;
}

/** The plain icon and no badge: a page that is not recorded. */
export const PLAIN: Readonly<ToolbarState> = { revisit: false, badge: '' };

/**
 * The state for a tab whose visit was just recorded, from its page's visit count (as the
 * interface counts them): a first visit flashes a tick; a revisit shows the revisit icon and the
 * number of visits, at most three characters, for as long as the tab shows the page.
 */
export function toolbarState(visits: number | null): ToolbarState {
  if (visits === null || !Number.isFinite(visits) || visits < 1) return { ...PLAIN };
  if (visits === 1) return { revisit: false, badge: '✓', badgeFor: FIRST_VISIT_BADGE_MS };
  return { revisit: true, badge: visits > 99 ? '99+' : String(Math.floor(visits)) };
}
