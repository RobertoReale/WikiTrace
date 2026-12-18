// The view of each tab. A tab not built yet says so: the task that builds it removes it from
// NOT_BUILT and puts its view in VIEWS.

import type { ComponentType } from 'preact';
import { EmptyState } from './empty';
import { TABS, type TabId } from './router';

/** What each tab not built yet will do. */
export const NOT_BUILT: Partial<Record<TabId, string>> = {
  map: 'One bubble per cluster of what you have been reading about, sized by subjects and named.',
  explore: 'The graph of your subjects, with the reason for every connection.',
  focus: 'One subject and its surroundings, one or two steps away.',
  trails: 'Your reading sessions, each drawn as the tree of what led to what.',
  library: 'Every page in a table you can search, sort and filter.',
  reading: 'The pages you saved to read later.',
  import: "Your browser's history, Google Takeout and WikiTrace 1's data, brought into the archive.",
  settings: 'Sites, pause, online lookups, backup, sync and deletion.',
};

function placeholder(id: TabId): ComponentType {
  const label = TABS.find((tab) => tab.id === id)?.label ?? id;
  const NotBuilt = () => (
    <EmptyState title={`${label} is not built yet`}>
      <p>{NOT_BUILT[id]}</p>
      <p class="muted">It arrives with a later version of WikiTrace 2. Pages you read are recorded meanwhile.</p>
    </EmptyState>
  );
  NotBuilt.displayName = `NotBuilt(${id})`;
  return NotBuilt;
}

export type Views = Record<TabId, ComponentType>;

export const VIEWS: Views = {
  map: placeholder('map'),
  explore: placeholder('explore'),
  focus: placeholder('focus'),
  trails: placeholder('trails'),
  library: placeholder('library'),
  reading: placeholder('reading'),
  import: placeholder('import'),
  settings: placeholder('settings'),
};
