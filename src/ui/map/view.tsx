// The Map tab (BRIEF.md section 11, PLAN.md task 5.4): one bubble per cluster, sized by its
// subjects, coloured by its topic and named, with lines for the strongest connections between
// clusters and the groups of unconnected subjects set apart below. It answers "what have I been
// reading about?" at a glance, and it is the tab the dashboard opens on.
//
// The graph worker builds the graph, finds the clusters and places the bubbles (src/graph/map.ts):
// nothing here lays anything out (PLAN.md section 2, invariant 4). The Map asks for its own view
// of the graph, the clusters and their bubbles without the subjects and edges it does not draw,
// so that its page takes in kilobytes rather than 10,000 subjects. That view comes before the
// subjects' layout; the worker goes on laying them out and caches the result, so Explore then
// opens at once.
//
// SVG is enough for at most 60 bubbles; the smaller clusters are counted, "and 25 smaller groups",
// which opens them as a list. Each bubble is a link: opening it goes to Explore limited to that
// cluster. Tab moves between bubbles, the largest first, Enter opens one and F2 renames it, as does
// the Rename button of the bar above the map, which names the bubble last pointed at.
//
// Renaming is done in place, in a field over the label; the name is the owner's for good
// (names.ts). Each label has the room the worker gave it, and is cut short with an ellipsis once
// measured, so that labels never run into each other. Names are page titles or the owner's text:
// they are set as text, never as HTML (invariant 11).

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { APART_CAPTION, subjectCount, type MapBubble } from '../../graph/map';
import type { GraphStage, GraphView, GraphViewCluster } from '../../worker/protocol';
import { archive } from '../archive';
import { EmptyState } from '../empty';
import { exploreHash } from '../graph/address';
import { GraphClient } from '../graph/client';
import { capsNote } from '../graph/filters';
import { PALETTES } from '../graph/palette';
import { hrefOf } from '../router';
import { theme } from '../theme';
import { showToast } from '../toasts';
import { MAX_NAME, ownName, setClusterName } from './names';

type Status = { kind: 'building'; stage: GraphStage } | { kind: 'drawn' } | { kind: 'empty' } | { kind: 'failed'; message: string };

const STAGES: Readonly<Record<GraphStage, string>> = {
  reading: 'Reading the archive…',
  building: 'Finding the connections…',
  clustering: 'Grouping the subjects…',
  // The Map is drawn before the subjects are placed: this stage is never shown.
  placing: 'Placing the groups…',
};

/** The thinnest and the thickest line between two bubbles. */
const LINK_WIDTH = { least: 1, most: 6 };

/** The narrowest field a name is typed in, wider than a small bubble's label. */
const FIELD_WIDTH = 160;

function groups(n: number): string {
  return `${n.toLocaleString('en')} ${n === 1 ? 'group' : 'groups'}`;
}

/** Where Explore shows the cluster `id` alone. */
function exploreOf(id: string): string {
  return exploreHash({ filters: { cluster: id } });
}

/**
 * Cuts every line of every label in `svg` short with an ellipsis to the room it has (`data-fit`),
 * measured as drawn. Every line is written first and measured after, and the cuts are found with
 * `getSubStringLength`, which changes nothing: so the page lays itself out once for all of them,
 * rather than once for every line and every try of a cut.
 */
function fitLabels(svg: SVGSVGElement, ellipsis: SVGTextElement): void {
  const lines = [...svg.querySelectorAll<SVGTextElement>('text[data-fit]')];
  for (const line of lines) line.textContent = line.getAttribute('data-text') ?? '';
  const dots = ellipsis.getComputedTextLength();
  const cuts: [SVGTextElement, string][] = [];
  for (const line of lines) {
    const room = Number(line.getAttribute('data-fit'));
    const text = line.getAttribute('data-text') ?? '';
    if (line.getComputedTextLength() <= room) continue;
    // The longest start that leaves room for the ellipsis, with a unit to spare for kerning.
    const fits = (n: number): boolean => n === 0 || line.getSubStringLength(0, n) + dots + 1 <= room;
    let low = 0;
    let high = text.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (fits(middle)) low = middle;
      else high = middle - 1;
    }
    // Never between the two halves of a character outside the Basic Multilingual Plane.
    const last = text.charCodeAt(low - 1);
    if (low > 0 && last >= 0xd800 && last <= 0xdbff) low--;
    cuts.push([line, `${text.slice(0, low).trimEnd()}…`]);
  }
  for (const [line, text] of cuts) line.textContent = text;
}

interface FieldProps {
  bubble: MapBubble;
  name: string;
  line: number;
  gap: number;
  onDone: (typed: string | undefined) => void;
}

/** The field a cluster is renamed in, over its label: Enter or leaving it keeps the name, Escape does not. */
function NameField({ bubble, name, line, gap, onDone }: FieldProps) {
  const input = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const finish = (typed: string | undefined): void => {
    if (finished.current) return;
    finished.current = true;
    onDone(typed);
  };
  const width = Math.max(bubble.labelWidth, FIELD_WIDTH);
  return (
    <foreignObject x={bubble.x - width / 2} y={bubble.y + bubble.r + gap - 2} width={width} height={2 * line + 4}>
      <input
        ref={input}
        class="map-name-field"
        type="text"
        // Names are titles in several languages: a spelling check would underline most of them.
        spellcheck={false}
        aria-label="Name of the group"
        maxLength={MAX_NAME}
        defaultValue={name}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            finish(event.currentTarget.value);
          } else if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            finish(undefined);
          }
        }}
        onBlur={(event) => { finish(event.currentTarget.value); }}
      />
    </foreignObject>
  );
}

export function MapView() {
  const client = useRef<GraphClient | undefined>(undefined);
  const svg = useRef<SVGSVGElement>(null);
  const ellipsis = useRef<SVGTextElement>(null);
  const [status, setStatus] = useState<Status>({ kind: 'building', stage: 'reading' });
  const [view, setView] = useState<GraphView | undefined>(undefined);
  /** Names given since the graph came, by cluster id: shown at once, before any rebuild. */
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  /** The bubble last pointed at or focused, by index in `view.map.bubbles`: the bar's. */
  const [current, setCurrent] = useState<number | undefined>(undefined);
  /** The bubble being renamed. */
  const [renaming, setRenaming] = useState<number | undefined>(undefined);
  const [restOpen, setRestOpen] = useState(false);
  /** Whether the worker has finished with the graph, its layout cached: what tests wait for. */
  const [settled, setSettled] = useState(false);
  const palette = PALETTES[theme.value];

  useEffect(() => {
    const graphs = new GraphClient({
      report: () => {
        // Shown by the view itself, with its own Retry: a toast would outlive the tab.
      },
    });
    client.current = graphs;
    graphs.build(
      {},
      {
        onProgress: (stage) => {
          setStatus({ kind: 'building', stage });
        },
        onGraph: (graph) => {
          setView(graph);
          setNames(new Map());
          setCurrent(undefined);
          setRenaming(undefined);
          setStatus(graph.counts.shownSubjects === 0 ? { kind: 'empty' } : { kind: 'drawn' });
        },
        onDone: () => {
          setSettled(true);
        },
        onFailed: (message) => {
          setView(undefined);
          setStatus({ kind: 'failed', message });
        },
      },
      { map: true },
    );
    return () => {
      graphs.dispose();
      client.current = undefined;
    };
  }, []);

  // After the bubbles are painted, in a task of its own: drawing 60 bubbles and measuring their
  // labels in one task kept the page's thread busy for some 200 ms on a busy machine. A label is
  // empty until it is fitted, and a renamed one keeps its fitted text until then, so none is ever
  // seen running into another. Pointing at a bubble changes none of them.
  useEffect(() => {
    if (svg.current && ellipsis.current) fitLabels(svg.current, ellipsis.current);
  }, [view, names, renaming, status.kind]);

  const retry = (): void => {
    setStatus({ kind: 'building', stage: 'reading' });
    setSettled(false);
    client.current?.retry();
  };

  const nameOf = (cluster: GraphViewCluster): string => names.get(cluster.id) ?? cluster.name;

  const focusBubble = (id: string): void => {
    svg.current?.querySelector<SVGAElement>(`a[data-cluster="${CSS.escape(id)}"]`)?.focus();
  };

  /** Keeps what the owner typed for the cluster as its name, shown at once and saved. */
  const rename = (cluster: GraphViewCluster, typed: string): void => {
    const own = ownName(typed, cluster.autoName);
    const before = nameOf(cluster);
    const shown = own ?? cluster.autoName;
    if (shown === before && own !== undefined) return;
    setNames((last) => new Map(last).set(cluster.id, shown));
    archive()
      .then((db) => setClusterName(db, cluster.id, own))
      .catch((error: unknown) => {
        setNames((last) => new Map(last).set(cluster.id, before));
        showToast(`The name could not be saved: ${error instanceof Error ? error.message : String(error)}`, { kind: 'error' });
      });
  };

  const map = view?.map;
  // The Map's view carries no subjects: their number is in the counts.
  const total = view?.counts.shownSubjects ?? 0;
  const strongest = useMemo(() => Math.max(...(map?.links.map((link) => link.weight) ?? []), 0), [map]);
  const caps = view ? capsNote(view.counts) : '';
  const pointed = current === undefined ? undefined : map?.bubbles[current];
  const pointedCluster = pointed === undefined ? undefined : view?.clusters[pointed.cluster];

  return (
    <section class="map" aria-label="Map of what you read" data-settled={settled ? 'true' : 'false'}>
      <p class="map-status" role="status">
        {status.kind === 'building' && STAGES[status.stage]}
        {status.kind === 'drawn' && view && `${subjectCount(total)} in ${groups(view.clusters.length)}`}
      </p>
      {caps !== '' && status.kind === 'drawn' && <p class="graph-caps">{caps}</p>}
      {status.kind === 'drawn' && view && map && (
        <>
          {/* Always there, so that the map never moves under the pointer. */}
          <div class="map-bar" role="group" aria-label="Group pointed at">
            {pointed && pointedCluster ? (
              <>
                <span class="map-bar-name">{nameOf(pointedCluster)}</span>
                <span class="map-bar-count">{subjectCount(pointedCluster.size)}</span>
                <a class="btn-secondary" href={exploreOf(pointedCluster.id)}>
                  Open in Explore
                </a>
                <button type="button" class="btn-secondary" onClick={() => { setRenaming(current); }}>
                  Rename
                </button>
              </>
            ) : (
              <span class="muted">Open a group to explore it. Select one and press F2 to rename it.</span>
            )}
          </div>
          <div class="map-stage">
            <svg ref={svg} class="map-svg" viewBox={`0 0 ${String(map.width)} ${String(map.height)}`} width={map.width} height={map.height} role="group" aria-label="Groups of subjects">
              {/* What an ellipsis measures, in the widest of the labels' two styles. */}
              <text ref={ellipsis} class="map-name" x={0} y={0} visibility="hidden" aria-hidden="true" font-size={map.text.size}>
                …
              </text>
              <g class="map-links" aria-hidden="true">
                {map.links.map((link) => {
                  const [a, b] = [map.bubbles[link.a], map.bubbles[link.b]];
                  if (!a || !b) return null;
                  const width = LINK_WIDTH.least + (LINK_WIDTH.most - LINK_WIDTH.least) * (strongest > 0 ? link.weight / strongest : 0);
                  return <line key={`${String(link.a)}-${String(link.b)}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke-width={width} />;
                })}
              </g>
              {map.apartCaption !== undefined && (
                // At the left edge of the bubbles: a label is at least as wide as its bubble.
                <text class="map-caption" x={Math.min(...map.bubbles.map((bubble) => bubble.x - bubble.labelWidth / 2))} y={map.apartCaption} font-size={map.text.size}>
                  {APART_CAPTION}
                </text>
              )}
              {map.bubbles.map((bubble, at) => {
                const cluster = view.clusters[bubble.cluster];
                if (!cluster) return null;
                const name = nameOf(cluster);
                const count = subjectCount(cluster.size);
                const first = bubble.y + bubble.r + map.text.gap + map.text.size;
                return (
                  <a
                    key={cluster.id}
                    class={cluster.unconnected ? 'map-bubble apart' : 'map-bubble'}
                    href={exploreOf(cluster.id)}
                    data-cluster={cluster.id}
                    data-size={cluster.size}
                    aria-label={`${name}, ${count}`}
                    aria-keyshortcuts="F2"
                    onMouseEnter={() => { setCurrent(at); }}
                    onFocus={() => { setCurrent(at); }}
                    onKeyDown={(event) => {
                      if (event.key === 'F2') {
                        event.preventDefault();
                        setCurrent(at);
                        setRenaming(at);
                      }
                    }}
                  >
                    <title>{`${name} · ${count}`}</title>
                    <circle cx={bubble.x} cy={bubble.y} r={bubble.r} fill={palette.topics[cluster.colour]} />
                    {renaming !== at && (
                      <g font-size={map.text.size}>
                        {/* Written by `fitLabels`, cut short to their room. */}
                        <text class="map-name" data-text={name} data-fit={bubble.labelWidth} x={bubble.x} y={first} text-anchor="middle" />
                        <text class="map-count" data-text={count} data-fit={bubble.labelWidth} x={bubble.x} y={first + map.text.line} text-anchor="middle" />
                      </g>
                    )}
                  </a>
                );
              })}
              {renaming !== undefined &&
                (() => {
                  const bubble = map.bubbles[renaming];
                  const cluster = bubble === undefined ? undefined : view.clusters[bubble.cluster];
                  if (!bubble || !cluster) return null;
                  return (
                    <NameField
                      key={cluster.id}
                      bubble={bubble}
                      name={nameOf(cluster)}
                      line={map.text.line}
                      gap={map.text.gap}
                      onDone={(typed) => {
                        if (typed !== undefined) rename(cluster, typed);
                        setRenaming(undefined);
                        // Back to the bubble, once the field has left the page.
                        requestAnimationFrame(() => { focusBubble(cluster.id); });
                      }}
                    />
                  );
                })()}
            </svg>
          </div>
          {map.rest.length > 0 && (
            <div class="map-rest">
              <button type="button" class="btn-link" aria-expanded={restOpen} onClick={() => { setRestOpen(!restOpen); }}>
                {`and ${map.rest.length.toLocaleString('en')} smaller ${map.rest.length === 1 ? 'group' : 'groups'}`}
              </button>
              {restOpen && (
                <ul class="map-rest-list" aria-label="Smaller groups">
                  {map.rest.map((index) => {
                    const cluster = view.clusters[index];
                    if (!cluster) return null;
                    return (
                      <li key={cluster.id}>
                        <a href={exploreOf(cluster.id)} data-cluster={cluster.id} data-size={cluster.size}>
                          <span class="map-swatch" style={{ background: palette.topics[cluster.colour] }} aria-hidden="true" />
                          {nameOf(cluster)}
                        </a>{' '}
                        <span class="muted">{subjectCount(cluster.size)}</span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </>
      )}
      {status.kind === 'empty' && (
        <EmptyState title="Nothing to map yet" action={<a class="btn-primary" href={hrefOf('import')}>Import your history</a>}>
          <p>The map groups the subjects you read about once you have read articles on Wikipedia, Treccani or Il Post.</p>
        </EmptyState>
      )}
      {status.kind === 'failed' && (
        <EmptyState title="The map could not be made" action={<button type="button" class="btn-primary" onClick={retry}>Retry</button>}>
          <p class="boundary-message">{status.message}</p>
        </EmptyState>
      )}
    </section>
  );
}
