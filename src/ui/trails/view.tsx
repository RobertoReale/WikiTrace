// Trails (BRIEF.md section 11, PLAN.md task 6.2): the reading sessions, newest first, each drawn
// as the tree of what led to what, with the time of every visit. A step the archive did not record
// but inferred from the links of the page before is marked "probably". The sessions of a single
// page are folded together by day, so that a day of quick look-ups is one line and not twenty.
//
// The sessions are read as the owner scrolls (load.ts): a sentinel below the last one asks for
// more when it comes near the view. Only the sessions near the view are in the page (window.ts),
// and each renders once, so the thousandth session costs what the first did.

import { memo } from 'preact/compat';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { DEFAULT_SITES } from '../../core/sites';
import { dayKey, foldByDay, type Session, type TrailItem, type TrailNode } from '../../core/sessions';
import type { SiteId, Visit } from '../../core/types';
import { onArchiveChange } from '../../db/changes';
import { DB_NAME } from '../../db/index';
import { archive } from '../archive';
import { EmptyState } from '../empty';
import { hrefOf } from '../router';
import { TrailReader, TRAIL_STORES, type TrailPage } from './load';
import { estimateHeight, ITEM_GAP, itemWindow, offsetsOf, OVERSCAN_PX } from './window';

/** Sessions asked for at a time: more than a tall window shows, so a scroll rarely waits. */
const BATCH = 25;

/** How near the view the sentinel asks for more. */
const AHEAD = '1200px';

const SITE_NAMES: Record<SiteId, string> = {
  ...(Object.fromEntries(DEFAULT_SITES.map((site) => [site.id, site.name])) as Record<Exclude<SiteId, 'custom'>, string>),
  custom: 'Other sites',
};

const DAY = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const TIME = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
}

function Time({ at, format = TIME }: { at: number; format?: Intl.DateTimeFormat }) {
  return <time dateTime={new Date(at).toISOString()}>{format.format(at)}</time>;
}

type Pages = ReadonlyMap<string, TrailPage>;

function PageLink({ page, fallback }: { page: TrailPage | undefined; fallback: string }) {
  if (!page) return <span class="trail-gone">{fallback}</span>;
  return (
    <a href={page.url} target="_blank" rel="noreferrer" title={page.url} class={page.kind === 'article' ? undefined : 'trail-other'}>
      {page.title}
    </a>
  );
}

function Node({ node, parent, pages, depth }: { node: TrailNode<Visit>; parent: TrailNode<Visit> | undefined; pages: Pages; depth: number }) {
  const { visit, step } = node;
  const page = pages.get(visit.page);
  const origin = visit.from === undefined ? undefined : pages.get(visit.from);
  return (
    <li class={`trail-node trail-${step}`} data-step={step} data-page={visit.page} data-time={visit.time}>
      <span class="trail-visit">
        <Time at={visit.time} /> <PageLink page={page} fallback="A page no longer in the archive" />
        {page && <span class="trail-site">{SITE_NAMES[page.site]}</span>}
        {step === 'inferred' && parent && (
          <span class="trail-mark" title="No origin was recorded for this visit; this page links to it, and was read just before.">
            probably from {pages.get(parent.visit.page)?.title ?? 'the page above'}
          </span>
        )}
        {step === 'outside' && <span class="trail-mark">from {origin ? origin.title : 'a page no longer in the archive'}</span>}
      </span>
      {node.children.length > 0 && (
        <ul class={depth >= 8 ? 'trail-children trail-flat' : 'trail-children'}>
          {node.children.map((child) => (
            <Node key={child.visit.id ?? child.visit.time} node={child} parent={node} pages={pages} depth={depth + 1} />
          ))}
        </ul>
      )}
    </li>
  );
}

const SessionCard = memo(function SessionCard({ itemKey, session, pages }: { itemKey: string; session: Session<Visit>; pages: Pages }) {
  const sameDay = DAY.format(session.start) === DAY.format(session.end);
  return (
    <article class="trail-session" data-key={itemKey} data-start={session.start} data-end={session.end} aria-label={`Session of ${DAY.format(session.start)}, ${TIME.format(session.start)}`}>
      <header class="trail-head">
        <h3>
          <Time at={session.start} format={DAY} />, <Time at={session.start} />
          {' – '}
          {sameDay ? <Time at={session.end} /> : <><Time at={session.end} format={DAY} />, <Time at={session.end} /></>}
        </h3>
        <span class="muted">{`${plural(session.visits.length, 'visit', 'visits')} · ${plural(session.pages, 'page', 'pages')}`}</span>
      </header>
      <ul class="trail-tree">
        {session.roots.map((node) => (
          <Node key={node.visit.id ?? node.visit.time} node={node} parent={undefined} pages={pages} depth={0} />
        ))}
      </ul>
    </article>
  );
});

const DayFold = memo(
  function DayFold({ itemKey, day, sessions, pages }: { itemKey: string; day: string; sessions: readonly Session<Visit>[]; pages: Pages }) {
    const first = sessions[0];
    if (!first) return null;
    return (
      <details class="trail-session trail-day" data-key={itemKey} data-day={day} data-start={sessions[sessions.length - 1]?.start} data-end={first.end}>
        <summary class="trail-head">
          <h3><Time at={first.start} format={DAY} /></h3>
          <span class="muted">{`${plural(sessions.length, 'page', 'pages')} read on their own`}</span>
        </summary>
        <ul class="trail-tree">
          {sessions.map((session) => {
            const visit = session.visits[0];
            if (!visit) return null;
            const page = pages.get(visit.page);
            return (
              <li key={session.start} class="trail-node trail-start" data-page={visit.page} data-time={visit.time}>
                <span class="trail-visit">
                  <Time at={session.start} /> <PageLink page={page} fallback="A page no longer in the archive" />
                  {page && <span class="trail-site">{SITE_NAMES[page.site]}</span>}
                  {session.visits.length > 1 && <span class="trail-mark">{`${plural(session.visits.length, 'visit', 'visits')}, until `}<Time at={session.end} /></span>}
                </span>
              </li>
            );
          })}
        </ul>
      </details>
    );
  },
  // A fold only grows, as older sessions of its day arrive.
  (before, after) => before.day === after.day && before.sessions.length === after.sessions.length && before.pages === after.pages,
);

function Item({ item, pages }: { item: TrailItem<Visit>; pages: Pages }) {
  return item.kind === 'session' ? (
    <SessionCard itemKey={item.key} session={item.session} pages={pages} />
  ) : (
    <DayFold itemKey={item.key} day={item.day} sessions={item.sessions} pages={pages} />
  );
}

/**
 * The items near the view, between two paddings that stand for the others: the document scrolls
 * as if every item were there. Each item's height is measured once it is in the page, and
 * estimated until then; the browser's scroll anchoring keeps what is in view still when an
 * estimate above it is corrected.
 */
function TrailList({ items, pages, sessions }: { items: readonly TrailItem<Visit>[]; pages: Pages; sessions: number }) {
  const list = useRef<HTMLDivElement>(null);
  const measured = useRef(new Map<string, number>());
  const [version, setVersion] = useState(0);
  const offsets = useMemo(
    () => offsetsOf(items.map((item) => measured.current.get(item.key) ?? estimateHeight(item))),
    // `version` counts the measurements that changed a height.
    [items, version],
  );
  const [range, setRange] = useState({ start: 0, end: 0 });

  const place = useCallback(() => {
    const element = list.current;
    if (!element) return;
    const top = -element.getBoundingClientRect().top;
    const next = itemWindow(offsets, top - OVERSCAN_PX, top + innerHeight + OVERSCAN_PX);
    setRange((current) => (current.start === next.start && current.end === next.end ? current : next));
  }, [offsets]);

  useLayoutEffect(place, [place]);
  useEffect(() => {
    let frame = 0;
    const later = (): void => {
      if (frame === 0) frame = requestAnimationFrame(() => { frame = 0; place(); });
    };
    addEventListener('scroll', later, { passive: true });
    addEventListener('resize', later);
    return () => {
      removeEventListener('scroll', later);
      removeEventListener('resize', later);
      cancelAnimationFrame(frame);
    };
  }, [place]);

  const observer = useMemo(
    () =>
      new ResizeObserver((entries) => {
        let changed = false;
        for (const entry of entries) {
          const key = (entry.target as HTMLElement).dataset['key'];
          const height = (entry.borderBoxSize[0]?.blockSize ?? entry.target.getBoundingClientRect().height) + ITEM_GAP;
          if (key !== undefined && Math.abs((measured.current.get(key) ?? -1) - height) > 0.5) {
            measured.current.set(key, height);
            changed = true;
          }
        }
        if (changed) setVersion((n) => n + 1);
      }),
    [],
  );
  // The items in the page change with each render: they are observed afresh.
  useLayoutEffect(() => {
    const element = list.current;
    if (!element) return;
    for (const child of Array.from(element.children)) observer.observe(child);
    return () => { observer.disconnect(); };
  });

  const count = items.length;
  const end = Math.min(range.end, count);
  const start = Math.min(range.start, end);
  const before = offsets[start] ?? 0;
  const after = (offsets[count] ?? 0) - (offsets[end] ?? 0);
  return (
    <div ref={list} class="trails-list" data-sessions={sessions} data-items={count} style={{ paddingTop: `${String(before)}px`, paddingBottom: `${String(after)}px` }}>
      {items.slice(start, end).map((item) => <Item key={item.key} item={item} pages={pages} />)}
    </div>
  );
}

interface State {
  sessions: Session<Visit>[];
  /**
   * The pages of the sessions read, one map that only grows: a batch adds its pages before its
   * sessions are shown, and the sessions shown already, given the same map, are not rendered again.
   */
  pages: Map<string, TrailPage>;
  done: boolean;
}

const start = (): State => ({ sessions: [], pages: new Map(), done: false });

export function TrailsView() {
  const [state, setState] = useState<State>(start);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<Error | undefined>(undefined);
  const [stale, setStale] = useState(false);
  // Bumped to read again from the newest.
  const [generation, setGeneration] = useState(0);
  // One reader per reading from the newest; it reads one batch at a time, so it says when it is busy.
  const reader = useRef<{ reader: Promise<TrailReader>; busy: boolean } | undefined>(undefined);
  const sentinel = useRef<HTMLDivElement>(null);

  const more = useCallback(async (): Promise<void> => {
    const current = reader.current;
    if (!current || current.busy) return;
    current.busy = true;
    setLoading(true);
    try {
      const batch = await (await current.reader).next(BATCH);
      if (reader.current !== current) return;
      setState((before) => {
        for (const [key, page] of batch.pages) before.pages.set(key, page);
        return { sessions: [...before.sessions, ...batch.sessions], pages: before.pages, done: batch.done };
      });
    } catch (error) {
      if (reader.current === current) setFailure(error instanceof Error ? error : new Error(`The archive could not be read: ${String(error)}`));
    } finally {
      current.busy = false;
      if (reader.current === current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    reader.current = { reader: archive().then((db) => new TrailReader(db)), busy: false };
    setState(start());
    setStale(false);
    void more();
  }, [generation, more]);

  // A change elsewhere does not move the list under the owner: it is offered.
  useEffect(
    () =>
      onArchiveChange((change) => {
        if (change.db === DB_NAME && change.stores.some((store) => TRAIL_STORES.includes(store))) setStale(true);
      }),
    [],
  );

  // The sentinel asks for more while it is near the view; after each batch it is looked at again.
  useEffect(() => {
    const element = sentinel.current;
    if (!element || state.done || loading) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void more();
      },
      { rootMargin: `0px 0px ${AHEAD} 0px` },
    );
    observer.observe(element);
    return () => { observer.disconnect(); };
  }, [state, loading, more]);

  // The sessions are folded again at each batch; the day of each start is worked out once.
  const days = useRef(new Map<number, string>());
  const items = useMemo(
    () =>
      foldByDay(state.sessions, (time) => {
        let day = days.current.get(time);
        if (day === undefined) {
          day = dayKey(time);
          days.current.set(time, day);
        }
        return day;
      }),
    [state.sessions],
  );

  if (failure) throw failure;
  if (state.done && state.sessions.length === 0) {
    return (
      <EmptyState title="No trails yet" action={<a class="btn-primary" href={hrefOf('import')}>Import your history</a>}>
        <p>Every time you read on Wikipedia, Treccani or Il Post, the pages you went through are drawn here, session by session. Import Chrome's history to see the past ones.</p>
      </EmptyState>
    );
  }
  const oldest = state.sessions[state.sessions.length - 1];
  return (
    <section class="trails" aria-label="Trails" aria-busy={loading}>
      <p class="trails-intro muted">
        Your reading, newest first, split where 30 minutes passed without a page. Each page hangs below the one it was opened from;{' '}
        <span class="trail-mark">probably</span> marks a step WikiTrace inferred from the links of the page read just before.
      </p>
      {stale && (
        <p class="trails-stale" role="status">
          The archive has changed.{' '}
          <button type="button" class="btn-secondary" onClick={() => { setGeneration((n) => n + 1); }}>
            Show the latest
          </button>
        </p>
      )}
      <TrailList items={items} pages={state.pages} sessions={state.sessions.length} />
      {state.done ? (
        oldest && (
          <p class="trails-end muted" data-oldest={oldest.start}>
            That is your first session, on <Time at={oldest.start} format={DAY} />.
          </p>
        )
      ) : (
        <div ref={sentinel} class="trails-more muted" role="status">
          {loading ? 'Reading older sessions…' : (
            <button type="button" class="btn-secondary" onClick={() => { void more(); }}>
              Show older sessions
            </button>
          )}
        </div>
      )}
    </section>
  );
}
