// A subject's panel in Explore (BRIEF.md section 11, PLAN.md task 5.2): why the subject is on the
// map and why each of its lines is drawn. Its pages, with links that open them; its visits, with
// dates; its topic, which the owner can change; and its connections, grouped by type and sorted
// by weight, each with its reason in a sentence and a button that moves to the subject at the
// other end. Focus shows the same panel for the subject in its centre (PLAN.md task 5.5).
//
// Everything here that came from a page (titles, tags) is written as text, through Preact, never
// as markup (PLAN.md section 2, invariant 11).

import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ReasonPart } from '../../core/reasons';
import { DEFAULT_SITES } from '../../core/sites';
import { TOPICS, topicName } from '../../core/topics';
import type { TopicId } from '../../core/types';
import type { GraphViewNode } from '../../worker/protocol';
import { archive } from '../archive';
import { GROUP_NAMES, type ConnectionGroup } from './connections';
import { PALETTES } from './palette';
import { loadSubject, type SubjectData } from './subject';
import { theme } from '../theme';

/** Visits listed with their dates; the rest are counted. */
export const VISITS_LISTED = 12;

/** The connections of the subject: being asked for, known, or not known to the worker yet. */
export type ConnectionsState = { kind: 'loading' } | { kind: 'known'; groups: ConnectionGroup[] } | { kind: 'unknown' };

export interface SubjectPanelProps {
  node: GraphViewNode;
  connections: ConnectionsState;
  pinned: boolean;
  /** Moves to the subject `id`. */
  onMove: (id: string) => void;
  /** Closes the panel; without it the panel has no close button, as in Focus, where it is always open. */
  onClose?: () => void;
  /** Links to the subject elsewhere, under its visits count: to Focus from Explore, to Explore from Focus. */
  actions?: ComponentChildren;
  /** The owner chose `topic` for the subject, or gave the choice back to WikiTrace (undefined). */
  onTopic: (topic: TopicId | undefined) => Promise<void>;
  onUnpin: () => void;
}

const DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const DAY_AND_TIME = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** A site as the interface names it; a custom site is its host. */
function siteName(site: string): string {
  return DEFAULT_SITES.find((known) => known.id === site)?.name ?? site;
}

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
}

function Reason({ parts }: { parts: readonly ReasonPart[] }) {
  return (
    <>
      {parts.map((part, i) => (typeof part === 'string' ? part : <em key={i}>{part.name}</em>))}
    </>
  );
}

function Visits({ data }: { data: SubjectData }) {
  const total = data.visits.length + data.undated;
  if (total === 0) return <p class="panel-note">No visits recorded.</p>;
  const listed = data.visits.slice(0, VISITS_LISTED);
  const earlier = data.visits.length - listed.length;
  return (
    <>
      <p class="panel-note">
        {plural(total, 'visit', 'visits')}
        {data.visits.length > 0 && data.visits.length < total && `, ${data.visits.length.toLocaleString('en')} with a date`}
      </p>
      <ol class="panel-visits">
        {listed.map((time) => (
          <li key={time}>
            <time dateTime={new Date(time).toISOString()}>{DAY_AND_TIME.format(time)}</time>
          </li>
        ))}
      </ol>
      {earlier > 0 && <p class="panel-note">{`and ${plural(earlier, 'earlier visit', 'earlier visits')}, the first on ${DAY.format(data.visits.at(-1) ?? 0)}`}</p>}
      {data.undated > 0 && <p class="panel-note">{`${plural(data.undated, 'visit', 'visits')} counted by version 1, without a date`}</p>}
    </>
  );
}

function Topic({ node, data, onTopic }: { node: GraphViewNode; data: SubjectData | undefined; onTopic: SubjectPanelProps['onTopic'] }) {
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<string | undefined>(undefined);
  const override = data?.override;
  const value = override === undefined ? 'auto' : override === 'mixed' ? 'mixed' : override;
  const colour = PALETTES[theme.value].topics[node.topic];
  const change = (next: string): void => {
    if (next === 'mixed') return;
    setSaving(true);
    setFailed(undefined);
    onTopic(next === 'auto' ? undefined : (next as TopicId))
      .catch((error: unknown) => {
        setFailed(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        setSaving(false);
      });
  };
  return (
    <section class="panel-section" aria-labelledby="panel-topic">
      <h3 id="panel-topic">Topic</h3>
      <p class="panel-topic">
        <span class="topic-swatch" style={{ background: colour }} aria-hidden="true" />
        <span class="panel-topic-name">{topicName(node.topic)}</span>
      </p>
      <label class="panel-field">
        <span>Topic of this subject</span>
        <select value={value} disabled={!data || saving} onChange={(event) => { change(event.currentTarget.value); }}>
          <option value="auto">Chosen by WikiTrace</option>
          {value === 'mixed' && <option value="mixed">Different on each page</option>}
          {TOPICS.map((topic) => (
            <option key={topic.id} value={topic.id}>
              {topic.name}
            </option>
          ))}
        </select>
      </label>
      {failed !== undefined && <p class="panel-error" role="alert">{`The topic could not be saved: ${failed}`}</p>}
    </section>
  );
}

function Connections({ state, onMove }: { state: ConnectionsState; onMove: (id: string) => void }) {
  if (state.kind === 'loading') return <p class="panel-note">Looking up its connections…</p>;
  if (state.kind === 'unknown') return <p class="panel-note">Its connections show once the graph is built.</p>;
  if (state.groups.length === 0) return <p class="panel-note">No connections: nothing links it to the other subjects yet.</p>;
  return (
    <>
      {state.groups.map((group) => (
        <section key={group.type} class="panel-group" aria-label={GROUP_NAMES[group.type]}>
          <h4>{`${GROUP_NAMES[group.type]} (${group.connections.length.toLocaleString('en')})`}</h4>
          <ul class="panel-connections">
            {group.connections.map((connection) => (
              <li key={`${connection.other}-${String(connection.weight)}`}>
                <button type="button" class="panel-connection" onClick={() => { onMove(connection.other); }}>
                  <Reason parts={connection.reason} />
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

export function SubjectPanel({ node, connections, pinned, onMove, onClose, actions, onTopic, onUnpin }: SubjectPanelProps) {
  const [data, setData] = useState<SubjectData | undefined>(undefined);
  const [failed, setFailed] = useState<string | undefined>(undefined);
  const heading = useRef<HTMLHeadingElement>(null);
  /** Raised after the owner's topic is saved, to read it back. */
  const [version, setVersion] = useState(0);
  const pagesKey = node.pages.join('\n');
  const changeTopic = (topic: TopicId | undefined): Promise<void> =>
    onTopic(topic).then(() => {
      setVersion((n) => n + 1);
    });

  useEffect(() => {
    let alive = true;
    setFailed(undefined);
    archive()
      .then((db) => loadSubject(db, node.pages))
      .then((loaded) => {
        if (alive) setData(loaded);
      })
      .catch((error: unknown) => {
        if (alive) setFailed(error instanceof Error ? error.message : String(error));
      });
    return () => {
      alive = false;
    };
    // Read again for other pages, and once the owner's topic is saved.
  }, [pagesKey, version]);

  useEffect(() => {
    setData(undefined);
    // A new subject: say so to a screen reader by moving there.
    heading.current?.focus();
  }, [node.id]);

  return (
    <aside class="graph-panel" aria-labelledby="panel-title">
      <header class="panel-header">
        <h2 id="panel-title" tabIndex={-1} ref={heading}>
          {node.label}
        </h2>
        {onClose && (
          <button type="button" class="btn-secondary panel-close" aria-label="Close the panel" onClick={onClose}>
            ×
          </button>
        )}
      </header>
      <p class="panel-note">
        {`${plural(node.visits, 'visit', 'visits')} · ${node.sites.map(siteName).join(', ')}`}
        {pinned && (
          <>
            {' · Pinned '}
            <button type="button" class="btn-link" onClick={onUnpin}>
              Unpin
            </button>
          </>
        )}
      </p>
      {actions !== undefined && <p class="panel-actions">{actions}</p>}
      {failed !== undefined && <p class="panel-error" role="alert">{`The archive could not be read: ${failed}`}</p>}

      <section class="panel-section" aria-labelledby="panel-pages">
        <h3 id="panel-pages">{node.pages.length === 1 ? 'Page' : `Pages (${node.pages.length.toLocaleString('en')})`}</h3>
        <ul class="panel-pages">
          {(data?.pages ?? []).map((page) => (
            <li key={page.key}>
              {page.url === undefined ? <span>{page.title}</span> : <a href={page.url} target="_blank" rel="noopener noreferrer">{page.title}</a>}
              <span class="panel-meta">{` ${siteName(page.site)}${page.lang === undefined ? '' : ` · ${page.lang}`} · ${plural(page.visits, 'visit', 'visits')}`}</span>
            </li>
          ))}
        </ul>
      </section>

      <section class="panel-section" aria-labelledby="panel-visits">
        <h3 id="panel-visits">Visits</h3>
        {data ? <Visits data={data} /> : <p class="panel-note">Reading…</p>}
      </section>

      <Topic node={node} data={data} onTopic={changeTopic} />

      <section class="panel-section" aria-labelledby="panel-connections">
        <h3 id="panel-connections">Connections</h3>
        <Connections state={connections} onMove={onMove} />
      </section>
    </aside>
  );
}
