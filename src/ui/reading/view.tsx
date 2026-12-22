// The Reading list tab (BRIEF.md section 11, PLAN.md task 6.4): the pages the owner saved to read
// later, from the popup or from version 1, of any site. Searched without accents, sorted, filtered
// by category, site and whether read; each entry's category is the owner's to change, an entry is
// removed with Undo, and marked read or unread by hand. An entry is also marked read by itself
// when its page is visited after it was saved (load.ts).
//
// Titles and categories are written through Preact as text, never as markup (PLAN.md section 2,
// invariant 11).

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ReadingEntry } from '../../core/types';
import { markRead, markUnread, removeFromReading, restoreReading, setReadingCategory } from '../../db/reading';
import { archive, useArchive } from '../archive';
import { EmptyState } from '../empty';
import { hrefOf } from '../router';
import { dismissToast, showToast } from '../toasts';
import { filterItems, narrows, NO_FILTERS, sortItems, SORTS, valuesOf, type ReadFilter, type ReadingFilters, type ReadingItem, type ReadingSort } from './list';
import { loadReading, READING_STORES } from './load';

/** How long Undo is offered after a removal. */
const UNDO_MS = 10_000;

const DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

/** The category select's value for the entries with none; a category is never empty, so no name gives it. */
const NO_CATEGORY = ' ';

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
}

function Day({ at }: { at: number }) {
  return <time dateTime={new Date(at).toISOString()}>{DAY.format(at)}</time>;
}

function failure(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function FilterBar({ items, filters, sort, onFilters, onSort }: {
  items: readonly ReadingItem[];
  filters: ReadingFilters;
  sort: ReadingSort;
  onFilters: (next: ReadingFilters) => void;
  onSort: (next: ReadingSort) => void;
}) {
  const set = (changes: Partial<ReadingFilters>): void => { onFilters({ ...filters, ...changes }); };
  const categories = valuesOf(items, 'category');
  const sites = valuesOf(items, 'site');
  return (
    <div class="library-filters" role="search" aria-label="Search and filter the reading list">
      <input
        type="search"
        class="library-search"
        aria-label="Search the reading list"
        placeholder="Search titles, categories and sites"
        value={filters.query}
        onInput={(event) => { set({ query: event.currentTarget.value }); }}
      />
      <label>
        Category{' '}
        <select
          value={filters.category === undefined ? '' : filters.category === '' ? NO_CATEGORY : filters.category}
          onChange={(event) => {
            const value = event.currentTarget.value;
            set({ category: value === '' ? undefined : value === NO_CATEGORY ? '' : value });
          }}
        >
          <option value="">All categories</option>
          {categories.map(({ value, count }) => (
            <option key={value} value={value === '' ? NO_CATEGORY : value}>
              {`${value === '' ? 'No category' : value} (${count.toLocaleString('en')})`}
            </option>
          ))}
        </select>
      </label>
      <label>
        Site{' '}
        <select value={filters.site ?? ''} onChange={(event) => { set({ site: event.currentTarget.value || undefined }); }}>
          <option value="">All sites</option>
          {sites.map(({ value, count }) => (
            <option key={value} value={value}>
              {`${value} (${count.toLocaleString('en')})`}
            </option>
          ))}
        </select>
      </label>
      <label>
        Show{' '}
        <select value={filters.status} onChange={(event) => { set({ status: event.currentTarget.value as ReadFilter }); }}>
          <option value="all">All</option>
          <option value="unread">To read</option>
          <option value="read">Read</option>
        </select>
      </label>
      <label>
        Sort by{' '}
        <select value={sort} onChange={(event) => { onSort(event.currentTarget.value as ReadingSort); }}>
          {SORTS.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

/** The entry's category, changed when the field is left or Enter is pressed. */
function Category({ item }: { item: ReadingItem }) {
  const [text, setText] = useState<string | null>(null);
  const save = (value: string): void => {
    setText(null);
    if (value.trim() === item.category) return;
    void archive()
      .then((db) => setReadingCategory(db, item.key, value))
      .catch((error: unknown) => { showToast(`The category could not be saved: ${failure(error)}`, { kind: 'error' }); });
  };
  return (
    <input
      type="text"
      class="reading-category"
      list="reading-categories"
      aria-label={`Category of ${item.title}`}
      placeholder="No category"
      value={text ?? item.category}
      onInput={(event) => { setText(event.currentTarget.value); }}
      onChange={(event) => { save(event.currentTarget.value); }}
    />
  );
}

function Item({ item, onRemove }: { item: ReadingItem; onRemove: (item: ReadingItem) => void }) {
  const mark = (read: boolean): void => {
    void archive()
      .then((db) => (read ? markRead(db, item.key) : markUnread(db, item.key)))
      .catch((error: unknown) => { showToast(`That did not work: ${failure(error)}`, { kind: 'error' }); });
  };
  return (
    <li class={`reading-item${item.read === null ? '' : ' is-read'}`} data-key={item.key}>
      <div class="reading-main">
        <a class="reading-title" href={item.url} target="_blank" rel="noopener noreferrer">
          {item.title}
        </a>
        <span class="reading-meta">
          {item.site} · saved <Day at={item.savedAt} />
        </span>
      </div>
      <Category item={item} />
      <span class="reading-status">
        {item.read === null ? (
          'To read'
        ) : (
          <>
            {item.read.by === 'visit' ? 'Read on ' : 'Marked read on '}
            <Day at={item.read.at} />
          </>
        )}
      </span>
      <span class="reading-actions">
        {item.read === null ? (
          <button type="button" class="btn-secondary" aria-label={`Mark ${item.title} as read`} onClick={() => { mark(true); }}>
            Mark as read
          </button>
        ) : (
          <button type="button" class="btn-secondary" aria-label={`Mark ${item.title} as unread`} onClick={() => { mark(false); }}>
            Mark as unread
          </button>
        )}
        <button type="button" class="btn-link" aria-label={`Remove ${item.title}`} onClick={() => { onRemove(item); }}>
          Remove
        </button>
      </span>
    </li>
  );
}

export function ReadingView() {
  const data = useArchive(READING_STORES, loadReading);
  const [filters, setFilters] = useState<ReadingFilters>(NO_FILTERS);
  const [sort, setSort] = useState<ReadingSort>('newest');
  // Removed entries are hidden at once, before the archive is read again.
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const lastRemoval = useRef<{ entries: ReadingEntry[]; toast: number } | undefined>(undefined);

  const items = data.ready ? data.value : [];
  const present = useMemo(() => (hidden.size === 0 ? items : items.filter((item) => !hidden.has(item.key))), [items, hidden]);
  const shown = useMemo(() => sortItems(filterItems(present, filters), sort), [present, filters, sort]);
  const categories = useMemo(() => valuesOf(present, 'category').filter(({ value }) => value !== ''), [present]);

  // Entries read again without the removed ones need hiding no more: one saved again later shows.
  useEffect(() => {
    const keys = new Set(items.map((item) => item.key));
    setHidden((current) => (current.size === 0 || [...current].every((key) => keys.has(key)) ? current : new Set([...current].filter((key) => keys.has(key)))));
  }, [items]);

  const unhide = (keys: readonly string[]): void => {
    setHidden((current) => new Set([...current].filter((key) => !keys.includes(key))));
  };

  const undo = async (entries: ReadingEntry[]): Promise<void> => {
    try {
      await restoreReading(await archive(), entries);
      unhide(entries.map((entry) => entry.key));
      showToast(entries.length === 1 ? 'It is back in your reading list.' : `${plural(entries.length, 'page is', 'pages are')} back in your reading list.`);
    } catch (error) {
      showToast(`The reading list could not be put back: ${failure(error)}`, { kind: 'error' });
    }
  };

  const remove = (item: ReadingItem): void => {
    setHidden((current) => new Set([...current, item.key]));
    void (async () => {
      try {
        const entries = await removeFromReading(await archive(), [item.key]);
        if (lastRemoval.current) dismissToast(lastRemoval.current.toast);
        const toast = showToast(`Removed “${item.title}” from your reading list.`, {
          timeout: UNDO_MS,
          action: { label: 'Undo', run: () => { void undo(entries); } },
        });
        lastRemoval.current = { entries, toast };
      } catch (error) {
        unhide([item.key]);
        showToast(`It could not be removed: ${failure(error)}`, { kind: 'error' });
      }
    })();
  };

  if (!data.ready) return <p class="muted">Reading the archive…</p>;

  if (present.length === 0) {
    return (
      <section class="reading" aria-label="Reading list">
        <EmptyState title="Your reading list is empty" action={<a class="btn-secondary" href={hrefOf('import')}>Import version 1's reading list</a>}>
          <p>Save a page to read later with “Add to reading list” in WikiTrace's toolbar popup, on any site.</p>
          <p class="muted">A saved page is marked read by itself when you next visit it.</p>
        </EmptyState>
      </section>
    );
  }

  const unread = present.reduce((n, item) => n + (item.read === null ? 1 : 0), 0);
  return (
    <section class="reading" aria-label="Reading list">
      <FilterBar items={present} filters={filters} sort={sort} onFilters={setFilters} onSort={setSort} />
      <p class="library-count reading-count" role="status" data-shown={shown.length}>
        {narrows(filters) ? `${plural(shown.length, 'page', 'pages')} of ${present.length.toLocaleString('en')}` : plural(shown.length, 'page', 'pages')}
        <span class="muted">{` · ${unread.toLocaleString('en')} to read`}</span>
      </p>
      <datalist id="reading-categories">
        {categories.map(({ value }) => (
          <option key={value} value={value} />
        ))}
      </datalist>
      {shown.length === 0 ? (
        <EmptyState
          title="No page matches"
          action={
            <button type="button" class="btn-secondary" onClick={() => { setFilters(NO_FILTERS); }}>
              Clear the search and filters
            </button>
          }
        >
          <p>Nothing in your reading list matches this search and these filters.</p>
        </EmptyState>
      ) : (
        <ul class="reading-list" aria-label="Saved pages">
          {shown.map((item) => (
            <Item key={item.key} item={item} onRemove={remove} />
          ))}
        </ul>
      )}
    </section>
  );
}
