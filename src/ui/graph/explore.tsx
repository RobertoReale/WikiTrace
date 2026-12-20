// The Explore tab (BRIEF.md section 11, PLAN.md tasks 5.1 and 5.2): the subject graph, drawn by
// the renderer from what the graph worker sends. The view asks the worker for the graph, hands the
// renderer the graph and then each new set of positions, and says meanwhile what is happening:
// the build's stage, the layout's progress, a lost WebGL context, a failure with Retry.
//
// Asking why (task 5.2): hovering a subject shows its neighbourhood; clicking it opens its panel
// (panel.tsx), whose connections the worker gives with their reasons. A connection moves to the
// subject at its other end. The chosen subject is in the address (address.ts). Escape closes the
// panel. Changing a subject's topic colours it at once and rebuilds the graph, keeping the camera
// where it is. Dragging a subject pins it, and the pin is saved (pins.ts).
//
// Without WebGL the graph cannot be drawn, and the view says so and offers the Library, which
// lists the same subjects (BRIEF.md section 12). The worker is not even started then.
//
// A failure is shown here with Retry rather than in a toast: a toast outlives the tab, and its
// Retry would start a build that no view is left to draw or to stop.
//
// Leaving the tab unmounts the view, which terminates the worker and kills the renderer, freeing
// its WebGL context.
//
// The renderer, with sigma, is loaded by `import()` as the tab opens, while the worker builds:
// about 900 KB of code that no other view needs (decision 5.1).

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { TopicId } from '../../core/types';
import type { GraphCounts } from '../../graph/build';
import type { GraphStage, GraphView, GraphViewNode } from '../../worker/protocol';
import { archive } from '../archive';
import { EmptyState } from '../empty';
import { hrefOf } from '../router';
import { theme } from '../theme';
import { exploreHash, subjectOfHash } from './address';
import { GraphClient } from './client';
import { groupConnections } from './connections';
import { SubjectPanel, type ConnectionsState } from './panel';
import { loadPins, savePin, type Pin } from './pins';
import type * as Renderer from './renderer';
import { setSubjectTopic } from './subject';
import { canDraw, WebGLUnavailable } from './webgl';

let rendererModule: Promise<typeof Renderer> | undefined;

/** The renderer's module, loaded once; a failed load is tried again next time. */
function loadRenderer(): Promise<typeof Renderer> {
  rendererModule ??= import('./renderer').catch((error: unknown) => {
    rendererModule = undefined;
    throw error;
  });
  return rendererModule;
}

/** The saved pins; none when they cannot be read, which only costs the owner's arrangement. */
function readPins(): Promise<Map<string, Pin>> {
  return archive()
    .then(loadPins)
    .catch((error: unknown) => {
      console.warn('The pins could not be read', error);
      return new Map<string, Pin>();
    });
}

type Status =
  | { kind: 'building'; stage: GraphStage }
  | { kind: 'drawn' }
  | { kind: 'empty' }
  | { kind: 'failed'; message: string }
  | { kind: 'no-webgl'; reason: string };

interface Layout {
  completed: number;
  total: number;
  final: boolean;
}

const STAGES: Readonly<Record<GraphStage, string>> = {
  reading: 'Reading the archive…',
  building: 'Finding the connections…',
  clustering: 'Grouping the subjects…',
  placing: 'Placing the subjects…',
};

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
}

/** "2,000 subjects · 8,123 connections", or "Showing 10,000 of 14,200 subjects · …" when the cap applies. */
function summary(counts: GraphCounts): string {
  const edges = Object.values(counts.edgesShown).reduce((sum, n) => sum + n, 0);
  const subjects =
    counts.shownSubjects < counts.subjects
      ? `Showing ${counts.shownSubjects.toLocaleString('en')} of ${plural(counts.subjects, 'subject', 'subjects')}`
      : plural(counts.shownSubjects, 'subject', 'subjects');
  return `${subjects} · ${plural(edges, 'connection', 'connections')}`;
}

export function ExploreView() {
  const canvas = useRef<HTMLDivElement>(null);
  const renderer = useRef<Renderer.GraphRenderer | undefined>(undefined);
  const client = useRef<GraphClient | undefined>(undefined);
  /** Whether the view is still in the page: the renderer loads asynchronously. */
  const alive = useRef(true);
  /** The graph to draw and its latest positions: what the renderer starts from, and what Redraw draws again. */
  const drawn = useRef<{ view: GraphView; xy: Float32Array } | undefined>(undefined);
  /** The saved pins, read once as the tab opens. */
  const pins = useRef<Promise<Map<string, Pin>> | undefined>(undefined);
  /** The chosen subject, for the renderer's callbacks, which outlive a render. */
  const chosen = useRef<string | undefined>(subjectOfHash(location.hash));
  /** A subject named by the address, to move the camera to once the graph has its final places. */
  const flyTo = useRef<string | undefined>(chosen.current);
  /** Whether the positions drawn are the layout's last. */
  const layoutFinal = useRef(false);
  const [status, setStatus] = useState<Status>(() => (canDraw() ? { kind: 'building', stage: 'reading' } : { kind: 'no-webgl', reason: 'This browser has WebGL turned off.' }));
  const [layout, setLayout] = useState<Layout | undefined>(undefined);
  const [counts, setCounts] = useState<GraphCounts | undefined>(undefined);
  const [zoom, setZoom] = useState(1);
  const [lost, setLost] = useState(false);
  /** The graph drawn, for the panel. */
  const [view, setView] = useState<GraphView | undefined>(undefined);
  const [selected, setSelected] = useState<string | undefined>(chosen.current);
  const [connections, setConnections] = useState<ConnectionsState>({ kind: 'loading' });
  /** A rebuild under way while the last graph stays drawn, as after a change of topic. */
  const [updating, setUpdating] = useState(false);
  /** Raised when a pin is made or undone, so that the panel says so. */
  const [, setPinned] = useState(0);
  const currentTheme = theme.value;

  const nodes = useMemo(() => new Map((view?.nodes ?? []).map((node) => [node.id, node])), [view]);
  const node: GraphViewNode | undefined = selected === undefined ? undefined : nodes.get(selected);

  /** Chooses `id` (or none), says so in the address, and moves the camera to it when `move`. */
  const choose = (id: string | undefined, move = false): void => {
    chosen.current = id;
    setSelected(id);
    const hash = exploreHash(id);
    if (location.hash !== hash) history.replaceState(history.state, '', hash);
    renderer.current?.setSelected(id);
    if (id !== undefined && move) renderer.current?.focusNode(id);
  };

  /** Moves to the subject the address names, once the graph has its final places. */
  const flyIfAsked = (): void => {
    const id = flyTo.current;
    if (id === undefined || !renderer.current) return;
    flyTo.current = undefined;
    if (drawn.current?.view.nodes.some((candidate) => candidate.id === id)) choose(id, true);
    else choose(undefined);
  };

  /** Draws the graph to draw, at its latest positions, in a new renderer; or says why it cannot. */
  const draw = (): void => {
    Promise.all([loadRenderer(), pins.current ?? readPins()])
      .then(([{ GraphRenderer }, saved]) => {
        const container = canvas.current;
        const last = drawn.current;
        // Left while the renderer loaded, or drawn meanwhile.
        if (!alive.current || !container || !last || renderer.current) return;
        renderer.current = GraphRenderer.create(
          container,
          last.view,
          last.xy,
          theme.peek(),
          {
            onZoom: setZoom,
            onContextLost: () => { setLost(true); },
            onContextRestored: () => { setLost(false); },
            onClickNode: (id) => { choose(id); },
            onPinned: (id, pin) => {
              setPinned((n) => n + 1);
              archive()
                .then((db) => savePin(db, id, pin))
                .catch((error: unknown) => {
                  console.warn('The pin could not be saved', error);
                });
            },
          },
          saved,
        );
        renderer.current.setSelected(chosen.current);
        setZoom(1);
        setLost(false);
        setStatus({ kind: 'drawn' });
        if (layoutFinal.current) flyIfAsked();
      })
      .catch((error: unknown) => {
        if (!alive.current) return;
        drawn.current = undefined;
        if (error instanceof WebGLUnavailable) {
          void client.current?.cancel();
          setStatus({ kind: 'no-webgl', reason: error.message });
        } else {
          // Out of reach of the view's error boundary, which sees only rendering.
          setStatus({ kind: 'failed', message: error instanceof Error ? error.message : String(error) });
        }
      });
  };

  useEffect(() => {
    if (status.kind === 'no-webgl') return undefined;
    alive.current = true;
    pins.current = readPins();
    // Loaded while the worker builds, so that it is there by the first positions.
    loadRenderer().catch(() => {
      // Reported by `draw`, which loads it again.
    });
    const graphs = new GraphClient({
      report: () => {
        // Shown by the view itself (onFailed), with its own Retry.
      },
    });
    client.current = graphs;
    /** A graph received whose first positions have not arrived yet. */
    let pending: GraphView | undefined;
    graphs.build(
      {},
      {
        onProgress: (stage) => {
          // A rebuild leaves the last graph drawn until the new one comes.
          if (drawn.current) setUpdating(true);
          else setStatus({ kind: 'building', stage });
        },
        onGraph: (graph) => {
          setCounts(graph.counts);
          if (graph.nodes.length === 0) {
            renderer.current?.kill();
            renderer.current = undefined;
            drawn.current = undefined;
            setView(undefined);
            setStatus({ kind: 'empty' });
            return;
          }
          pending = graph;
        },
        onPositions: ({ xy, completed, total, final }) => {
          setLayout({ completed, total, final });
          layoutFinal.current = final;
          if (pending) {
            const graph = pending;
            pending = undefined;
            drawn.current = { view: graph, xy };
            setView(graph);
            if (renderer.current) {
              // A rebuild: the owner stays where they were looking.
              renderer.current.setGraph(graph, xy, true);
              renderer.current.setSelected(chosen.current);
              setStatus({ kind: 'drawn' });
            } else {
              draw();
            }
          } else if (drawn.current) {
            drawn.current.xy = xy;
            renderer.current?.setPositions(xy);
          }
          if (final) flyIfAsked();
        },
        onDone: () => {
          setUpdating(false);
        },
        onFailed: (message) => {
          // Retry draws the graph anew.
          renderer.current?.kill();
          renderer.current = undefined;
          drawn.current = undefined;
          pending = undefined;
          setView(undefined);
          setUpdating(false);
          setStatus({ kind: 'failed', message });
        },
      },
    );
    return () => {
      alive.current = false;
      graphs.dispose();
      client.current = undefined;
      renderer.current?.kill();
      renderer.current = undefined;
    };
    // Built once per visit to the tab, and again after a change of topic; the period and the filters arrive with task 5.3.
  }, []);

  useEffect(() => {
    renderer.current?.setTheme(currentTheme);
  }, [currentTheme]);

  // The address can name another subject: Back, Forward, or a link.
  useEffect(() => {
    const follow = (): void => {
      const id = subjectOfHash(location.hash);
      if (id === chosen.current) return;
      if (id === undefined) choose(undefined);
      else if (layoutFinal.current && renderer.current) choose(id, true);
      else flyTo.current = id;
    };
    addEventListener('hashchange', follow);
    return () => {
      removeEventListener('hashchange', follow);
    };
  }, []);

  // A subject chosen that the graph no longer has, after a rebuild, closes its panel.
  useEffect(() => {
    if (view && selected !== undefined && !nodes.has(selected) && flyTo.current === undefined) choose(undefined);
  }, [view, selected]);

  // The connections of the chosen subject, from the worker, for each graph drawn.
  useEffect(() => {
    if (selected === undefined || !view) return undefined;
    let current = true;
    setConnections({ kind: 'loading' });
    const titleOf = (id: string): string => nodes.get(id)?.label ?? id;
    void (client.current?.connections(selected) ?? Promise.resolve(null)).then((edges) => {
      if (!current) return;
      setConnections(edges === null ? { kind: 'unknown' } : { kind: 'known', groups: groupConnections(selected, edges, titleOf) });
    });
    return () => {
      current = false;
    };
  }, [selected, view]);

  // Escape closes the panel.
  useEffect(() => {
    if (selected === undefined) return undefined;
    const close = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.defaultPrevented) choose(undefined);
    };
    addEventListener('keydown', close);
    return () => {
      removeEventListener('keydown', close);
    };
  }, [selected]);

  const retry = (): void => {
    setStatus({ kind: 'building', stage: 'reading' });
    client.current?.retry();
  };

  const redraw = (): void => {
    renderer.current?.kill();
    renderer.current = undefined;
    if (drawn.current) draw();
  };

  /** Saves the owner's topic for the chosen subject, colours it at once, and rebuilds the graph with it. */
  const changeTopic = async (subject: GraphViewNode, topic: TopicId | undefined): Promise<void> => {
    await setSubjectTopic(await archive(), subject.pages, topic);
    if (topic !== undefined) renderer.current?.setNodeTopic(subject.id, topic);
    setUpdating(true);
    client.current?.retry();
  };

  const unpin = (id: string): void => {
    renderer.current?.unpin(id);
    setPinned((n) => n + 1);
    archive()
      .then((db) => savePin(db, id, undefined))
      .catch((error: unknown) => {
        console.warn('The pin could not be removed', error);
      });
  };

  const refining = status.kind === 'drawn' && layout !== undefined && !layout.final && layout.total > 0;
  const panelOpen = status.kind === 'drawn' && node !== undefined;

  return (
    <section class="explore" aria-label="Subject graph">
      <div class="graph-bar">
        <p class="graph-status" role="status">
          {status.kind === 'building' && STAGES[status.stage]}
          {status.kind === 'drawn' && counts !== undefined && summary(counts)}
          {refining && (
            <span class="graph-progress">
              {' '}
              · Refining the layout{' '}
              <progress max={layout.total} value={layout.completed} aria-label="Layout" />
            </span>
          )}
          {status.kind === 'drawn' && updating && <span class="graph-updating"> · Updating the graph…</span>}
        </p>
        {status.kind === 'drawn' && (
          <div class="graph-camera" role="group" aria-label="Camera">
            <button type="button" class="btn-secondary" aria-label="Zoom in" onClick={() => renderer.current?.zoomIn()}>
              +
            </button>
            {/* Not announced: it changes on every frame of a zoom. */}
            <output class="graph-zoom" aria-label="Zoom" aria-live="off">{`${String(Math.round(zoom * 100))}%`}</output>
            <button type="button" class="btn-secondary" aria-label="Zoom out" onClick={() => renderer.current?.zoomOut()}>
              −
            </button>
            <button type="button" class="btn-secondary" onClick={() => renderer.current?.fit()}>
              Fit
            </button>
          </div>
        )}
      </div>
      {lost && status.kind === 'drawn' && (
        <div class="graph-notice" role="alert">
          <span>The browser took the graphics away from the graph; it is being drawn again.</span>
          <button type="button" class="btn-secondary" onClick={redraw}>
            Redraw now
          </button>
        </div>
      )}
      <div class={panelOpen ? 'graph-stage with-panel' : 'graph-stage'}>
        {/* Always in the page, and always with a size: sigma measures it on every frame. */}
        <div class="graph-canvas" ref={canvas} />
        {panelOpen && (
          <SubjectPanel
            node={node}
            connections={connections}
            pinned={renderer.current?.isPinned(node.id) ?? false}
            onMove={(id) => { choose(id, true); }}
            onClose={() => { choose(undefined); }}
            onTopic={(topic) => changeTopic(node, topic)}
            onUnpin={() => { unpin(node.id); }}
          />
        )}
        {status.kind === 'empty' && (
          <EmptyState title="Nothing to draw yet" action={<a class="btn-primary" href={hrefOf('import')}>Import your history</a>}>
            <p>Subjects appear here once you have read articles on Wikipedia, Treccani or Il Post.</p>
          </EmptyState>
        )}
        {status.kind === 'no-webgl' && (
          <EmptyState title="The graph cannot be drawn here" action={<a class="btn-primary" href={hrefOf('library')}>Open the Library</a>}>
            <p>Explore draws with WebGL, which this browser does not give: {status.reason}</p>
            <p>The Library lists the same subjects and pages.</p>
          </EmptyState>
        )}
        {status.kind === 'failed' && (
          <EmptyState title="The graph could not be built" action={<button type="button" class="btn-primary" onClick={retry}>Retry</button>}>
            <p class="boundary-message">{status.message}</p>
          </EmptyState>
        )}
      </div>
    </section>
  );
}
