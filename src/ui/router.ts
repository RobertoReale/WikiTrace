// Tabs live in the address's hash (`#/library`), so each tab has an address, Back and Forward
// move between tabs, and a reload stays on the same one.

import { signal } from '@preact/signals';

export type TabId = 'map' | 'explore' | 'focus' | 'trails' | 'library' | 'reading' | 'import' | 'settings';

export interface Tab {
  id: TabId;
  label: string;
}

/** In the order shown (BRIEF.md section 11). */
export const TABS: readonly Tab[] = [
  { id: 'map', label: 'Map' },
  { id: 'explore', label: 'Explore' },
  { id: 'focus', label: 'Focus' },
  { id: 'trails', label: 'Trails' },
  { id: 'library', label: 'Library' },
  { id: 'reading', label: 'Reading list' },
  { id: 'import', label: 'Import' },
  { id: 'settings', label: 'Settings' },
];

/** The tab an address without one opens. */
export const DEFAULT_TAB: TabId = 'map';

export function hrefOf(id: TabId): string {
  return `#/${id}`;
}

/** The tab a hash names, or null. Anything after the tab's name is left to the tab. */
export function tabOf(hash: string): TabId | null {
  const match = /^#\/([a-z]+)(?:[/?]|$)/.exec(hash);
  const id = match?.[1];
  return TABS.find((tab) => tab.id === id)?.id ?? null;
}

export const currentTab = signal<TabId>(DEFAULT_TAB);

/** Follows the hash from now on. An address naming no tab is replaced, not added to history. */
export function startRouter(): void {
  const follow = (): void => {
    const id = tabOf(location.hash);
    if (id === null) {
      history.replaceState(history.state, '', hrefOf(DEFAULT_TAB));
      currentTab.value = DEFAULT_TAB;
    } else {
      currentTab.value = id;
    }
  };
  addEventListener('hashchange', follow);
  follow();
}
