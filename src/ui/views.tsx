// The view of each tab.

import type { ComponentType } from 'preact';
import { ExploreView } from './graph/explore';
import { FocusView } from './graph/focus';
import { ImportView } from './import/view';
import { LibraryView } from './library/view';
import { MapView } from './map/view';
import { ReadingView } from './reading/view';
import type { TabId } from './router';
import { SettingsView } from './settings/view';
import { TrailsView } from './trails/view';

export type Views = Record<TabId, ComponentType>;

export const VIEWS: Views = {
  map: MapView,
  explore: ExploreView,
  focus: FocusView,
  trails: TrailsView,
  library: LibraryView,
  reading: ReadingView,
  import: ImportView,
  settings: SettingsView,
};
