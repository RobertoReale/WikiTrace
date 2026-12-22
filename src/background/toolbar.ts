// Draws the toolbar button of a tab: the revisit icon and the badge `src/core/toolbar.ts` decides.
// Settings given with a `tabId` belong to that tab only, and the browser forgets them when the
// tab closes, so nothing here needs keeping when the service worker stops. A tick still waiting
// to go when it stops stays until the tab's next navigation redraws the button.

import type { ToolbarState } from '../core/toolbar';

const PLAIN_ICON = { 16: 'icons/icon16.png', 48: 'icons/icon48.png', 128: 'icons/icon128.png' };
const REVISIT_ICON = { 16: 'icons/icon_revisit16.png', 48: 'icons/icon_revisit48.png', 128: 'icons/icon_revisit128.png' };
const BADGE_COLOUR = '#2563eb';
const TICK_COLOUR = '#16a34a';

/** The tab's badge to take away when its time is up, unless the tab was drawn again since. */
const pending = new Map<number, ReturnType<typeof setTimeout>>();

// The tab may have closed since its navigation: there is nothing left to draw on.
function ignore(): void {
  // Nothing to do.
}

export function drawToolbar(tabId: number, state: ToolbarState): void {
  const timer = pending.get(tabId);
  if (timer !== undefined) clearTimeout(timer);
  pending.delete(tabId);
  chrome.action.setIcon({ tabId, path: state.revisit ? REVISIT_ICON : PLAIN_ICON }).catch(ignore);
  if (state.badge !== '') chrome.action.setBadgeBackgroundColor({ tabId, color: state.revisit ? BADGE_COLOUR : TICK_COLOUR }).catch(ignore);
  chrome.action.setBadgeText({ tabId, text: state.badge }).catch(ignore);
  if (state.badgeFor !== undefined) {
    pending.set(
      tabId,
      setTimeout(() => {
        pending.delete(tabId);
        chrome.action.setBadgeText({ tabId, text: '' }).catch(ignore);
      }, state.badgeFor),
    );
  }
}

/** Forgets a closed tab's timer. */
export function forgetTab(tabId: number): void {
  const timer = pending.get(tabId);
  if (timer !== undefined) clearTimeout(timer);
  pending.delete(tabId);
}
