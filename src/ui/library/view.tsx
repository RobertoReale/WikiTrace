// The Library tab (BRIEF.md section 11, PLAN.md task 6.1): every page of the archive in a
// virtualised table, which makes only the rows in view (window.ts), searched without accents in
// titles, descriptions and tags, sorted by any column, filtered by site, topic and period, with
// the pages that are not articles shown on request. The owner sets the topic of one page or many,
// removes pages with Undo, opens a page's subject in Explore, and adds pages by address.
//
// The Library is the way to the archive without the graph (BRIEF.md section 11), so everything in
// it works from the keyboard: `/` goes to the search; in the table the arrows, Page Up, Page Down,
// Home and End move between rows, Space selects, Ctrl+A selects every row shown, Delete removes,
// Escape clears the selection, and Tab reaches the controls of the row in focus. Ctrl+Z, outside a
// text field, undoes the last removal while its message is shown.
//
// Text from pages (titles, descriptions, tags) is written through Preact as text, never as markup
// (PLAN.md section 2, invariant 11).

import { Fragment, type TargetedKeyboardEvent, type TargetedSubmitEvent } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { DEFAULT_SITES } from '../../core/sites';
import { TOPICS, topicName, UNSORTED, type PageTopic, type TopicChoice } from '../../core/topics';
import type { SiteId, TopicId } from '../../core/types';
import type { RemovedPage } from '../../db/record';
import { archive, useArchive } from '../archive';
import { EmptyState } from '../empty';
import { exploreHash } from '../graph/address';
import { SITE_IDS, TOPIC_IDS } from '../graph/filters';
import { setSubjectTopic } from '../graph/subject';
import { hrefOf } from '../router';
import { dismissToast, showToast } from '../toasts';
import { addList, type AddReport } from './add';
import { removePages, undoRemovals } from './remove';
import {
  DEFAULT_SORT,
  filterRows,
  firstDirection,
  GRAPH_TOPIC_STORES,
  loadGraphTopics,
  loadRowData,
  narrows,
  NO_FILTERS,
  pagesVisitedIn,
  periodOf,
  ROW_STORES,
  rowsOf,
  sortRows,
  type LibraryFilters,
  type LibraryRow,
  type LibrarySort,
  type SortColumn,
} from './rows';
import { ROW_HEIGHT, rowWindow, scrollToShow } from './window';

/** How long Undo is offered after a removal, in the message and by Ctrl+Z. */
const UNDO_MS = 10_000;

const SITE_NAMES: Record<SiteId, string> = {
  ...(Object.fromEntries(DEFAULT_SITES.map((site) => [site.id, site.name])) as Record<Exclude<SiteId, 'custom'>, string>),
  custom: 'Other sites',
};

const TOPIC_NAMES: ReadonlyMap<PageTopic, string> = new Map(TOPIC_IDS.map((topic) => [topic, topicName(topic)]));

const DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

const number = (n: number): string => n.toLocaleString('en');

function plural(n: number, one: string, many: string): string {
  return `${number(n)} ${n === 1 ? one : many}`;
}

const COLUMNS: readonly { id: SortColumn; label: string }[] = [
  { id: 'title', label: 'Page' },
  { id: 'site', label: 'Site' },
  { id: 'topic', label: 'Topic' },
  { id: 'visits', label: 'Visits' },
  { id: 'lastVisit', label: 'Last read' },
];

/** Whether a key press is typing in a field, where the Library's own keys must not act. */
function typing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  return target instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit'].includes(target.type);
}

// ---------------------------------------------------------------------------------------------
// Filters

function FilterBar({ filters, onChange, others }: { filters: LibraryFilters; onChange: (next: LibraryFilters) => void; others: number }) {
  const set = (changes: Partial<LibraryFilters>): void => { onChange({ ...filters, ...changes }); };
  return (
    <div class="library-filters" role="search" aria-label="Search and filter the pages">
      <input
        type="search"
        class="library-search"
        aria-label="Search pages"
        aria-keyshortcuts="/"
        placeholder="Search titles, descriptions and tags  ( / )"
        value={filters.query}
        onInput={(event) => { set({ query: event.currentTarget.value }); }}
      />
      <label>
        Site{' '}
        <select value={filters.site ?? ''} onChange={(event) => { set({ site: (event.currentTarget.value || undefined) as SiteId | undefined }); }}>
          <option value="">All sites</option>
          {SITE_IDS.map((site) => (
            <option key={site} value={site}>
              {SITE_NAMES[site]}
            </option>
          ))}
        </select>
      </label>
      <label>
        Topic{' '}
        <select value={filters.topic ?? ''} onChange={(event) => { set({ topic: (event.currentTarget.value || undefined) as PageTopic | undefined }); }}>
          <option value="">All topics</option>
          {TOPIC_IDS.map((topic) => (
            <option key={topic} value={topic}>
              {topicName(topic)}
            </option>
          ))}
        </select>
      </label>
      <label>
        Read from{' '}
        <input type="date" value={filters.from ?? ''} onChange={(event) => { set({ from: event.currentTarget.value || undefined }); }} />
      </label>
      <label>
        to{' '}
        <input type="date" value={filters.to ?? ''} onChange={(event) => { set({ to: event.currentTarget.value || undefined }); }} />
      </label>
      <label class="library-others">
        <input type="checkbox" checked={filters.others} onChange={(event) => { set({ others: event.currentTarget.checked }); }} /> Show other pages
        {others > 0 && <span class="muted">{` (${number(others)})`}</span>}
      </label>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Actions on the selection

function Actions({
  selected,
  onTopic,
  onRemove,
  onClear,
}: {
  selected: number;
  onTopic: (topic: TopicId | undefined) => Promise<void>;
  onRemove: () => void;
  onClear: () => void;
}) {
  const [choice, setChoice] = useState('');
  const [saving, setSaving] = useState(false);
  const none = selected === 0;
  const apply = (): void => {
    if (choice === '') return;
    setSaving(true);
    onTopic(choice === 'auto' ? undefined : (choice as TopicId))
      .then(() => { setChoice(''); })
      .catch((error: unknown) => {
        showToast(`The topic could not be saved: ${error instanceof Error ? error.message : String(error)}`, { kind: 'error' });
      })
      .finally(() => { setSaving(false); });
  };
  return (
    <div class="library-actions" role="toolbar" aria-label="Selected pages">
      <span class="library-selected" aria-live="polite">
        {none ? 'No page selected' : `${plural(selected, 'page', 'pages')} selected`}
      </span>
      <label>
        Topic of the selected{' '}
        <select value={choice} disabled={none || saving} onChange={(event) => { setChoice(event.currentTarget.value); }}>
          <option value="" disabled>
            Choose…
          </option>
          <option value="auto">Chosen by WikiTrace</option>
          {TOPICS.map((topic) => (
            <option key={topic.id} value={topic.id}>
              {topic.name}
            </option>
          ))}
        </select>
      </label>
      <button type="button" class="btn-secondary" disabled={none || saving || choice === ''} onClick={apply}>
        Set topic
      </button>
      <button type="button" class="btn-secondary" disabled={none} onClick={onRemove} aria-keyshortcuts="Delete">
        Remove
      </button>
      <button type="button" class="btn-link" disabled={none} onClick={onClear} aria-keyshortcuts="Escape">
        Clear selection
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Adding pages by address

/**
 * `open` shows the form at once, as on an empty Library, where it is one of the two ways in. It is
 * read once: the owner opens and closes the form after that, and it stays open with its report
 * when the pages added make the Library no longer empty.
 */
function AddPages({ open = false }: { open?: boolean }) {
  const [expanded, setExpanded] = useState(open);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<AddReport | undefined>(undefined);
  const [failed, setFailed] = useState<string | undefined>(undefined);
  const submit = (event: TargetedSubmitEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (text.trim() === '') return;
    setBusy(true);
    setFailed(undefined);
    void archive()
      .then((db) => addList(db, text))
      .then((result) => {
        setReport(result);
        // What was not recognised stays in the box, to be corrected and added again.
        setText(result.unrecognised.join('\n'));
      })
      .catch((error: unknown) => { setFailed(error instanceof Error ? error.message : String(error)); })
      .finally(() => { setBusy(false); });
  };
  return (
    <details class="library-add" open={expanded} onToggle={(event) => { setExpanded(event.currentTarget.open); }}>
      <summary>Add pages by address</summary>
      <form onSubmit={submit}>
        <label class="library-add-field">
          <span>Addresses of Wikipedia, Treccani or Il Post pages, one per line</span>
          <textarea rows={4} value={text} disabled={busy} onInput={(event) => { setText(event.currentTarget.value); }} />
        </label>
        <button type="submit" class="btn-primary" disabled={busy || text.trim() === ''}>
          Add
        </button>
      </form>
      {failed !== undefined && <p class="panel-error" role="alert">{`The pages could not be added: ${failed}`}</p>}
      {report && (
        <div class="library-add-report" role="status" aria-label="What was added">
          <p>
            {`Added ${plural(report.added, 'page', 'pages')}`}
            {report.known > 0 && `; ${plural(report.known, 'was', 'were')} already in the Library`}
            {report.repeated > 0 && `; ${plural(report.repeated, 'address', 'addresses')} repeated a page above`}.
          </p>
          {report.unrecognised.length > 0 && (
            <>
              <p>{`Not recognised, ${plural(report.unrecognised.length, 'line', 'lines')}: not a page of a site WikiTrace records. They are left in the box.`}</p>
              <ul class="library-unrecognised">
                {report.unrecognised.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </details>
  );
}

// ---------------------------------------------------------------------------------------------
// The table

interface TableProps {
  rows: readonly LibraryRow[];
  sort: LibrarySort;
  onSort: (column: SortColumn) => void;
  selected: ReadonlySet<string>;
  onToggle: (key: string) => void;
  onSelectAll: (all: boolean) => void;
  onRemove: (keys: readonly string[], focusIndex: number) => void;
  onClear: () => void;
  /** The row in focus, by index in `rows`; the table keeps it in range. */
  active: number;
  onActive: (index: number) => void;
  /** Raised to put the focus on the active row after the next render. */
  focusRequest: { current: boolean };
  scroller: { current: HTMLDivElement | null };
}

function Row({ row, index, active, selected, onToggle }: { row: LibraryRow; index: number; active: boolean; selected: boolean; onToggle: (key: string) => void }) {
  const tab = active ? 0 : -1;
  const article = row.kind === 'article';
  return (
    <tr
      class={selected ? 'library-row is-selected' : 'library-row'}
      data-index={index}
      data-key={row.key}
      aria-rowindex={index + 2}
      aria-selected={selected}
      tabIndex={tab}
    >
      <td class="library-check">
        <input type="checkbox" tabIndex={tab} checked={selected} aria-label={`Select ${row.title}`} onChange={() => { onToggle(row.key); }} />
      </td>
      <th scope="row" class="library-title">
        <a href={row.url} target="_blank" rel="noreferrer" tabIndex={tab} title={row.url}>
          {row.title}
        </a>
        <span class="library-description">
          {row.description ?? (row.tags.length > 0 ? row.tags.join(' · ') : article ? '' : 'Not an article')}
        </span>
      </th>
      <td class="library-site">
        {SITE_NAMES[row.site]}
        {row.lang !== undefined && <span class="muted">{` · ${row.lang}`}</span>}
      </td>
      <td class="library-topic">
        {topicName(row.topic)}
        {row.reason === 'override' && <span class="library-yours" title="The topic you chose">{' · yours'}</span>}
      </td>
      <td class="library-visits">{number(row.visits)}</td>
      <td class="library-last">{row.lastVisit > 0 ? <time dateTime={new Date(row.lastVisit).toISOString()}>{DAY.format(row.lastVisit)}</time> : '—'}</td>
      <td class="library-graph">
        {article ? (
          <a class="btn-link" tabIndex={tab} href={exploreHash({ subject: row.subject, filters: {} })} aria-label={`Show ${row.title} in the graph`}>
            Show in graph
          </a>
        ) : (
          <span class="muted">Not in the graph</span>
        )}
      </td>
    </tr>
  );
}

function Table({ rows, sort, onSort, selected, onToggle, onSelectAll, onRemove, onClear, active, onActive, focusRequest, scroller }: TableProps) {
  const [view, setView] = useState({ top: 0, height: 600 });
  const header = useRef<HTMLTableSectionElement>(null);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const measure = (): void => { setView({ top: element.scrollTop, height: element.clientHeight }); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => { observer.disconnect(); };
  }, []);

  // The focus follows the active row when the keyboard moved it: scrolled into view first, so that
  // the row is made, then focused once it is.
  useLayoutEffect(() => {
    if (!focusRequest.current) return;
    const element = scroller.current;
    if (!element) return;
    const headerHeight = header.current?.offsetHeight ?? 0;
    const top = scrollToShow(active, element.scrollTop, element.clientHeight, headerHeight);
    if (top !== element.scrollTop) {
      element.scrollTop = top;
      setView({ top, height: element.clientHeight });
      return;
    }
    const target = element.querySelector<HTMLElement>(`tr[data-index="${String(active)}"]`);
    if (target) {
      focusRequest.current = false;
      target.focus({ preventScroll: true });
    }
  });

  const { start, end } = rowWindow(view.top, view.height, rows.length);
  // The tabbable row: the active one when it is made, else the first made, so Tab always finds the table.
  const tabbable = active >= start && active < end ? active : start;
  const allSelected = rows.length > 0 && rows.every((row) => selected.has(row.key));
  const page = Math.max(1, Math.floor(view.height / ROW_HEIGHT) - 1);

  const move = (index: number): void => {
    const next = Math.max(0, Math.min(rows.length - 1, index));
    focusRequest.current = true;
    onActive(next);
  };

  const onKeyDown = (event: TargetedKeyboardEvent<HTMLTableSectionElement>): void => {
    // Keys typed in a control of a row are the control's, but for the arrows on a checkbox or a link.
    const target = event.target as HTMLElement;
    if (typing(target)) return;
    const row = rows[active];
    switch (event.key) {
      case 'ArrowDown':
        move(active + 1);
        break;
      case 'ArrowUp':
        move(active - 1);
        break;
      case 'PageDown':
        move(active + page);
        break;
      case 'PageUp':
        move(active - page);
        break;
      case 'Home':
        move(0);
        break;
      case 'End':
        move(rows.length - 1);
        break;
      case ' ':
        if (target instanceof HTMLInputElement) return; // a checkbox toggles itself
        if (row) onToggle(row.key);
        break;
      case 'Delete':
        if (selected.size > 0) onRemove([...selected], active);
        else if (row) onRemove([row.key], active);
        focusRequest.current = true;
        break;
      case 'Escape':
        onClear();
        break;
      case 'a':
        if (!(event.ctrlKey || event.metaKey)) return;
        onSelectAll(true);
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  return (
    <div
      class="library-scroll"
      ref={scroller}
      onScroll={(event) => { setView({ top: event.currentTarget.scrollTop, height: event.currentTarget.clientHeight }); }}
    >
      <table class="library-table" aria-label="Pages" aria-rowcount={rows.length + 1} aria-multiselectable="true">
        <colgroup>
          <col class="library-col-check" />
          <col class="library-col-title" />
          <col class="library-col-site" />
          <col class="library-col-topic" />
          <col class="library-col-visits" />
          <col class="library-col-last" />
          <col class="library-col-graph" />
        </colgroup>
        <thead ref={header}>
          <tr aria-rowindex={1}>
            <th scope="col" class="library-check">
              <input
                type="checkbox"
                checked={allSelected}
                aria-label={allSelected ? 'Clear the selection' : `Select all ${plural(rows.length, 'page', 'pages')} shown`}
                onChange={(event) => { onSelectAll(event.currentTarget.checked); }}
              />
            </th>
            {COLUMNS.map((column) => (
              <th
                key={column.id}
                scope="col"
                class={`library-${column.id}`}
                aria-sort={sort.column === column.id ? (sort.descending ? 'descending' : 'ascending') : undefined}
              >
                <button type="button" class="library-sort" onClick={() => { onSort(column.id); }}>
                  {column.label}
                  <span aria-hidden="true">{sort.column === column.id ? (sort.descending ? ' ▼' : ' ▲') : ''}</span>
                </button>
              </th>
            ))}
            <th scope="col" class="library-graph">
              <span class="visually-hidden">Graph</span>
            </th>
          </tr>
        </thead>
        <tbody
          onKeyDown={onKeyDown}
          onFocusIn={(event) => {
            const tr = (event.target as HTMLElement).closest<HTMLElement>('tr[data-index]');
            const index = Number(tr?.dataset['index']);
            if (Number.isInteger(index) && index !== active) onActive(index);
          }}
        >
          {start > 0 && (
            <tr class="library-spacer" aria-hidden="true" style={{ height: `${String(start * ROW_HEIGHT)}px` }}>
              <td colSpan={7} />
            </tr>
          )}
          {rows.slice(start, end).map((row, offset) => (
            <Row key={row.key} row={row} index={start + offset} active={start + offset === tabbable} selected={selected.has(row.key)} onToggle={onToggle} />
          ))}
          {end < rows.length && (
            <tr class="library-spacer" aria-hidden="true" style={{ height: `${String((rows.length - end) * ROW_HEIGHT)}px` }}>
              <td colSpan={7} />
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// The view

export function LibraryView() {
  const data = useArchive(ROW_STORES, loadRowData);
  const graphTopics = useArchive<Map<string, TopicChoice>>(GRAPH_TOPIC_STORES, loadGraphTopics);
  const [filters, setFilters] = useState<LibraryFilters>(NO_FILTERS);
  const [sort, setSort] = useState<LibrarySort>(DEFAULT_SORT);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [active, setActive] = useState(0);
  // Pages removed and not read back yet, hidden at once so that the row goes when Delete is pressed.
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [visited, setVisited] = useState<{ period: string; keys: ReadonlySet<string> } | undefined>(undefined);
  const lastRemoval = useRef<{ removals: RemovedPage[]; toast: number; timer: number } | undefined>(undefined);
  const focusRequest = useRef(false);
  const scroller = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLDivElement>(null);

  const rows = useMemo(
    () => (data.ready ? rowsOf(data.value.pages, data.value.facts, data.value.overrides, graphTopics.ready ? graphTopics.value : undefined) : []),
    [data, graphTopics],
  );
  // Sorted once per archive read or change of order; a key press only filters the sorted rows.
  const sorted = useMemo(() => sortRows(rows, sort, TOPIC_NAMES), [rows, sort]);

  const period = periodOf(filters);
  const periodKey = period === undefined ? '' : `${String(period.from)}-${String(period.to)}`;
  useEffect(() => {
    if (period === undefined) return;
    let alive = true;
    void archive()
      .then((db) => pagesVisitedIn(db, period))
      .then((keys) => { if (alive) setVisited({ period: periodKey, keys }); });
    return () => { alive = false; };
  }, [periodKey, rows]);
  const visitedNow = period === undefined ? undefined : visited?.period === periodKey ? visited.keys : undefined;

  const shown = useMemo(() => {
    const filtered = filterRows(sorted, filters, visitedNow);
    return hidden.size === 0 ? filtered : filtered.filter((row) => !hidden.has(row.key));
  }, [sorted, filters, visitedNow, hidden]);
  const others = useMemo(() => rows.reduce((n, row) => n + (row.kind === 'article' ? 0 : 1), 0), [rows]);

  // Rows read again after a removal no longer hold the removed pages, which need hiding no more;
  // a selection keeps only pages that still exist.
  useEffect(() => {
    const keys = new Set(rows.map((row) => row.key));
    setHidden((current) => (current.size === 0 ? current : new Set([...current].filter((key) => keys.has(key)))));
    setSelected((current) => (current.size === 0 || [...current].every((key) => keys.has(key)) ? current : new Set([...current].filter((key) => keys.has(key)))));
  }, [rows]);

  // The active row stays within the rows shown.
  const activeIndex = Math.max(0, Math.min(active, shown.length - 1));

  const undo = async (): Promise<void> => {
    const last = lastRemoval.current;
    if (!last) return;
    lastRemoval.current = undefined;
    clearTimeout(last.timer);
    dismissToast(last.toast);
    try {
      await undoRemovals(await archive(), last.removals);
      setHidden((current) => {
        const next = new Set(current);
        for (const removal of last.removals) next.delete(removal.page.key);
        return next;
      });
      showToast(`${plural(last.removals.length, 'page is', 'pages are')} back.`);
    } catch (error) {
      showToast(`The pages could not be put back: ${error instanceof Error ? error.message : String(error)}`, { kind: 'error' });
    }
  };

  const remove = (keys: readonly string[], focusIndex: number): void => {
    if (keys.length === 0) return;
    setHidden((current) => new Set([...current, ...keys]));
    setSelected(new Set());
    setActive(focusIndex);
    void (async () => {
      try {
        const removals = await removePages(await archive(), keys);
        const previous = lastRemoval.current;
        if (previous) {
          clearTimeout(previous.timer);
          dismissToast(previous.toast);
        }
        const one = removals.length === 1;
        const toast = showToast(`Removed ${plural(removals.length, 'page', 'pages')}. ${one ? 'Its' : 'Their'} visits are gone, and an import will not bring ${one ? 'it' : 'them'} back.`, {
          timeout: UNDO_MS,
          action: { label: 'Undo', run: () => { void undo(); } },
        });
        const timer = window.setTimeout(() => {
          if (lastRemoval.current?.toast === toast) lastRemoval.current = undefined;
        }, UNDO_MS);
        lastRemoval.current = { removals, toast, timer };
      } catch (error) {
        setHidden((current) => new Set([...current].filter((key) => !keys.includes(key))));
        showToast(`The pages could not be removed: ${error instanceof Error ? error.message : String(error)}`, { kind: 'error' });
      }
    })();
  };

  // `/` goes to the search, Ctrl+Z undoes the last removal; neither while typing in a field.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (typing(event.target) || event.altKey) return;
      if (event.key === '/' && !event.ctrlKey && !event.metaKey) {
        search.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
        event.preventDefault();
      } else if (event.key.toLowerCase() === 'z' && (event.ctrlKey || event.metaKey) && !event.shiftKey && lastRemoval.current) {
        event.preventDefault();
        focusRequest.current = scroller.current?.contains(document.activeElement) ?? false;
        void undo();
      }
    };
    addEventListener('keydown', onKey);
    return () => { removeEventListener('keydown', onKey); };
  }, []);

  const changeFilters = (next: LibraryFilters): void => {
    setFilters(next);
    setActive(0);
    if (scroller.current) scroller.current.scrollTop = 0;
  };

  const changeSort = (column: SortColumn): void => {
    setSort((current) => (current.column === column ? { column, descending: !current.descending } : { column, descending: firstDirection(column) }));
  };

  const toggle = (key: string): void => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const selectAll = (all: boolean): void => {
    setSelected(all ? new Set(shown.map((row) => row.key)) : new Set());
  };

  const setTopic = async (topic: TopicId | undefined): Promise<void> => {
    const keys = [...selected];
    await setSubjectTopic(await archive(), keys, topic);
    showToast(topic === undefined ? `WikiTrace chooses the topic of ${plural(keys.length, 'page', 'pages')} again.` : `${plural(keys.length, 'page is', 'pages are')} now in ${topicName(topic)}.`);
  };

  if (!data.ready) return <p class="muted">Reading the archive…</p>;

  const listed = filters.others ? rows.length : rows.length - others;
  const empty = rows.length === 0;
  return (
    <section class="library" aria-label="Library">
      {empty ? (
        <EmptyState key="empty" title="The Library is empty" action={<a class="btn-primary" href={hrefOf('import')}>Import your history</a>}>
          <p>Every page you read on Wikipedia, Treccani or Il Post is listed here. Import Chrome's history, or add pages by address below.</p>
        </EmptyState>
      ) : (
        <Fragment key="list">
          <div ref={search}>
            <FilterBar filters={filters} onChange={changeFilters} others={others} />
          </div>
          {/* `data-query` is the search the rows shown answer: the end-to-end tests time a key press to it. */}
          <p class="library-count" role="status" data-shown={shown.length} data-query={filters.query}>
            {narrows(filters) ? `${plural(shown.length, 'page', 'pages')} of ${number(listed)}` : plural(shown.length, 'page', 'pages')}
            {graphTopics.ready && graphTopics.value.size === 0 && rows.some((row) => row.topic === UNSORTED) && (
              <span class="muted"> · topics from neighbouring pages show once the graph has been built</span>
            )}
          </p>
          <Actions
            selected={selected.size}
            onTopic={setTopic}
            onRemove={() => { remove([...selected], activeIndex); }}
            onClear={() => { setSelected(new Set()); }}
          />
          {shown.length === 0 ? (
            <EmptyState
              title="No page matches"
              action={
                <button type="button" class="btn-secondary" onClick={() => { changeFilters({ ...NO_FILTERS, others: filters.others }); }}>
                  Clear the search and filters
                </button>
              }
            >
              <p>Nothing in the Library matches this search and these filters.</p>
            </EmptyState>
          ) : (
            <Table
              rows={shown}
              sort={sort}
              onSort={changeSort}
              selected={selected}
              onToggle={toggle}
              onSelectAll={selectAll}
              onRemove={remove}
              onClear={() => { setSelected(new Set()); }}
              active={activeIndex}
              onActive={setActive}
              focusRequest={focusRequest}
              scroller={scroller}
            />
          )}
        </Fragment>
      )}
      {/* Keyed, so that the form and its report stay when the pages added end the empty state. */}
      <AddPages key="add" open={empty} />
    </section>
  );
}
