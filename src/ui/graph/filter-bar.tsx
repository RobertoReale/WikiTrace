// Explore's filters and search on screen (BRIEF.md section 11, PLAN.md task 5.3): a search that
// flies to the subject found, toggles for sites and edge types, the period, and the legend of the
// topics, which is the topic filter. Each choice says how many subjects or connections it holds
// (filters.ts), so that the owner sees what a click will show before making it.
//
// The legend sits above the graph rather than over it, so that its colours never cover the
// subjects drawn in the same colours.
//
// Subjects' names are page titles: written as text, through Preact (PLAN.md section 2, invariant 11).

import { useMemo, useState } from 'preact/hooks';
import { DEFAULT_SITES } from '../../core/sites';
import { topicName, type PageTopic } from '../../core/topics';
import type { SiteId } from '../../core/types';
import { EDGE_TYPES, type EdgeType } from '../../graph/build';
import type { GraphView } from '../../worker/protocol';
import { theme } from '../theme';
import { GROUP_NAMES } from './connections';
import { clusterName, hasPeriod, SITE_IDS, toggled, TOPIC_IDS, type ExploreFilters, type FilterCounts, type FiltersInput } from './filters';
import { PALETTES } from './palette';
import { searchIndexOf, searchSubjects } from './search';

function siteName(site: SiteId): string {
  return DEFAULT_SITES.find((known) => known.id === site)?.name ?? 'Other sites';
}

const count = (n: number | undefined): string => (n ?? 0).toLocaleString('en');

interface ToggleProps {
  on: boolean;
  label: string;
  n: number | undefined;
  swatch?: { colour: string; line?: boolean };
  onToggle: () => void;
}

function Toggle({ on, label, n, swatch, onToggle }: ToggleProps) {
  return (
    <button type="button" class="filter-toggle" aria-pressed={on} onClick={onToggle}>
      {swatch && <span class={swatch.line === true ? 'filter-swatch line' : 'filter-swatch'} style={{ background: swatch.colour }} aria-hidden="true" />}
      <span class="filter-name">{label}</span>
      <span class="filter-count">{count(n)}</span>
    </button>
  );
}

interface FilterBarProps {
  view: GraphView | undefined;
  filters: ExploreFilters;
  counts: FilterCounts | undefined;
  /** 1 at the index of each subject shown, when the filters hide some. */
  shown: Uint8Array | undefined;
  onFilters: (next: FiltersInput) => void;
  /** Moves to the subject `id` and opens its panel. */
  onFind: (id: string) => void;
}

export function FilterBar({ view, filters, counts, shown, onFilters, onFind }: FilterBarProps) {
  const palette = PALETTES[theme.value];
  // Only what the graph has: a site or a topic with no subject would be a choice that shows nothing.
  const present = useMemo(() => {
    const sites = new Set<SiteId>();
    const topics = new Set<PageTopic>();
    for (const node of view?.nodes ?? []) {
      topics.add(node.topic);
      for (const site of node.sites) sites.add(site);
    }
    return { sites: SITE_IDS.filter((site) => sites.has(site)), topics: TOPIC_IDS.filter((topic) => topics.has(topic)) };
  }, [view]);
  // A choice left undefined lets everything in; the view makes the result one of a kind.
  const set = (change: FiltersInput): void => {
    onFilters({ ...filters, ...change });
  };
  const isOn = <T,>(selected: readonly T[] | undefined, value: T): boolean => selected === undefined || selected.includes(value);

  return (
    <div class="graph-filters">
      <div class="filter-row">
        <SearchBox view={view} shown={shown} onFind={onFind} />
        {filters.cluster !== undefined && (
          <div class="filter-group filter-cluster" role="group" aria-label="Cluster">
            <span>
              Only <strong>{clusterName(view, filters) ?? 'a cluster this graph does not have'}</strong>
            </span>
            <button type="button" class="btn-secondary" onClick={() => { set({ cluster: undefined }); }}>
              Every cluster
            </button>
          </div>
        )}
        {present.sites.length > 1 && (
          <div class="filter-group" role="group" aria-label="Sites">
            {present.sites.map((site) => (
              <Toggle key={site} on={isOn(filters.sites, site)} label={siteName(site)} n={counts?.sites.get(site)} onToggle={() => { set({ sites: toggled(filters.sites, SITE_IDS, site) }); }} />
            ))}
          </div>
        )}
        <div class="filter-group" role="group" aria-label="Connections">
          {EDGE_TYPES.map((type: EdgeType) => (
            <Toggle
              key={type}
              on={isOn(filters.edges, type)}
              label={GROUP_NAMES[type]}
              n={counts?.edges.get(type)}
              swatch={{ colour: palette.edges[type], line: true }}
              onToggle={() => { set({ edges: toggled(filters.edges, EDGE_TYPES, type) }); }}
            />
          ))}
        </div>
        <div class="filter-group filter-period" role="group" aria-label="Period">
          <label>
            <span>From</span>
            <input type="date" value={filters.from ?? ''} max={filters.to} onChange={(event) => { set({ from: event.currentTarget.value === '' ? undefined : event.currentTarget.value }); }} />
          </label>
          <label>
            <span>To</span>
            <input type="date" value={filters.to ?? ''} min={filters.from} onChange={(event) => { set({ to: event.currentTarget.value === '' ? undefined : event.currentTarget.value }); }} />
          </label>
          {hasPeriod(filters) && (
            <button type="button" class="btn-secondary" onClick={() => { set({ from: undefined, to: undefined }); }}>
              Any time
            </button>
          )}
        </div>
      </div>
      {present.topics.length > 0 && (
        <div class="filter-row graph-legend" role="group" aria-label="Topics">
          {present.topics.map((topic) => (
            <Toggle
              key={topic}
              on={isOn(filters.topics, topic)}
              label={topicName(topic)}
              n={counts?.topics.get(topic)}
              swatch={{ colour: palette.topics[topic] }}
              onToggle={() => { set({ topics: toggled(filters.topics, TOPIC_IDS, topic) }); }}
            />
          ))}
          {/* Always there, so that the legend's lines never change as topics are clicked off. */}
          <button type="button" class="btn-secondary" disabled={filters.topics === undefined} onClick={() => { set({ topics: undefined }); }}>
            All topics
          </button>
        </div>
      )}
    </div>
  );
}

interface SearchBoxProps {
  view: GraphView | undefined;
  shown: Uint8Array | undefined;
  onFind: (id: string) => void;
}

/** Text that finds subjects by name, whatever the accents and capitals; Enter or a click moves to one. */
function SearchBox({ view, shown, onFind }: SearchBoxProps) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const index = useMemo(() => (view ? searchIndexOf(view) : undefined), [view]);
  const result = useMemo(() => (view && index ? searchSubjects(view, index, query, shown) : { found: [], hidden: 0 }), [view, index, query, shown]);
  const find = (i: number | undefined): void => {
    const node = i === undefined ? undefined : view?.nodes[i];
    if (!node) return;
    setOpen(false);
    onFind(node.id);
  };
  const listed = open && query.trim() !== '';
  return (
    <div
      class="graph-search"
      onFocusOut={(event) => {
        // A click on a result moves the focus inside; anywhere else closes the list.
        if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setOpen(false);
      }}
    >
      <input
        type="search"
        aria-label="Find a subject"
        placeholder="Find a subject"
        spellcheck={false}
        value={query}
        onInput={(event) => {
          setQuery(event.currentTarget.value);
          setOpen(true);
        }}
        onFocus={() => { setOpen(true); }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            find(result.found[0]);
          } else if (event.key === 'Escape' && listed) {
            // Closes the list, not the subject's panel.
            event.preventDefault();
            setOpen(false);
          }
        }}
      />
      {listed && (
        <div class="search-results">
          {result.found.length > 0 ? (
            <ul aria-label="Subjects found">
              {result.found.map((i) => (
                <li key={view?.nodes[i]?.id}>
                  <button type="button" onClick={() => { find(i); }}>
                    {view?.nodes[i]?.label}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            result.hidden === 0 && <p class="search-none">No subject is called that.</p>
          )}
          {result.hidden > 0 && <p class="search-hidden">{`${count(result.hidden)} more hidden by the filters`}</p>}
        </div>
      )}
    </div>
  );
}
