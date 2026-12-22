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
//
// Filters and search (task 5.3, filters.ts, filter-bar.tsx): site, topic and edge type hide
// subjects and edges of the graph drawn, in the same frame; the period asks the worker for
// another graph, drawn in place of this one. The filters are in the address with the subject.
// The status says how much is shown, and says so in words when a cap of the build applies.
//
// The Map opens Explore limited to one cluster (task 5.4): a filter like the others, in the
// address, which the camera frames once the layout is done.
//
// A subject's panel opens Focus on it (task 5.5, focus.tsx).
//
// Speed (task 5.6, BRIEF.md section 12, docs/performance.md): the renderer is made, and sigma's
// shaders compiled, while the worker reads and builds; a graph that comes is taken in over tasks
// of its own (`show`), with the bars above it shown at once so that the canvas keeps its size, and drawn
// once it has its places.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { TopicId } from '../../core/types';
import type { GraphCounts } from '../../graph/build';
import type { GraphStage, GraphView, GraphViewNode } from '../../worker/protocol';
import { archive } from '../archive';
import { dayStamp, saveFile } from '../download';
import { EmptyState } from '../empty';
import { hrefOf } from '../router';
import { theme } from '../theme';
import { showToast } from '../toasts';
import { DEFAULT_STEPS, exploreHash, focusHash, stateOfHash } from './address';
import type { GraphHandlers } from './client';
import { GraphClient } from './client';
import { groupConnections } from './connections';
import { FilterBar } from './filter-bar';
import { buildFiltersOf, capsNote, filterCounts, hasPeriod, hidesAny, normalFilters, summary, visibilityOf, type ExploreFilters, type FilterCounts, type FiltersInput, type Visibility } from './filters';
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

/** Whether two sets of filters are the same, as their addresses are. */
function sameFilters(a: ExploreFilters, b: ExploreFilters): boolean {
  return exploreHash({ filters: a }) === exploreHash({ filters: b });
}

function samePeriod(a: ExploreFilters, b: ExploreFilters): boolean {
  return a.from === b.from && a.to === b.to;
}

export function ExploreView() {
  const initial = useMemo(() => stateOfHash(location.hash), []);
  const canvas = useRef<HTMLDivElement>(null);
  const renderer = useRef<Renderer.GraphRenderer | undefined>(undefined);
  const client = useRef<GraphClient | undefined>(undefined);
  /** Whether the view is still in the page: the renderer loads asynchronously. */
  const alive = useRef(true);
  /** The graph to draw and its latest positions, once there are any: what the renderer is given, and what Redraw draws again. */
  const drawn = useRef<{ view: GraphView; xy: Float32Array | undefined } | undefined>(undefined);
  /** The graph the renderer has been given: `drawn`'s, some tasks after it comes (`show`). */
  const given = useRef<GraphView | undefined>(undefined);
  /** The graph on screen: the one given, from its first frame. */
  const shown = useRef<GraphView | undefined>(undefined);
  /** Whether a renderer is being made. */
  const making = useRef(false);
  /** The saved pins, read once as the tab opens. */
  const pins = useRef<Promise<Map<string, Pin>> | undefined>(undefined);
  /** The chosen subject, for the renderer's callbacks, which outlive a render. */
  const chosen = useRef<string | undefined>(initial.subject);
  /** The filters, for the same callbacks. */
  const filtering = useRef<ExploreFilters>(initial.filters);
  /** A subject named by the address, to move the camera to once the graph has its final places. */
  const flyTo = useRef<string | undefined>(chosen.current);
  /** Whether the camera frames the cluster the address limits the graph to once it has its final places. */
  const frameCluster = useRef(initial.filters.cluster !== undefined);
  /** Whether the positions drawn are the layout's last. */
  const layoutFinal = useRef(false);
  /** Whether the next graph keeps the camera where it is: yes after a change of topic, no after a change of period. */
  const keepCamera = useRef(true);
  /** What the build's answers go to, kept for the builds a change of period asks for. */
  const handlers = useRef<GraphHandlers>({});
  /** What the filters show of the graph drawn, for a renderer made after it was worked out. */
  const visible = useRef<{ view: GraphView; visibility: Visibility } | undefined>(undefined);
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
  const [filters, setFilters] = useState<ExploreFilters>(initial.filters);
  const currentTheme = theme.value;

  const nodes = useMemo(() => new Map((view?.nodes ?? []).map((node) => [node.id, node])), [view]);
  const node: GraphViewNode | undefined = selected === undefined ? undefined : nodes.get(selected);
  const hiding = hidesAny(filters);
  // Worked out again only when the graph or what the renderer hides changes, not the period.
  const visibility = useMemo(() => (view ? visibilityOf(view, filters) : undefined), [view, filters.sites, filters.topics, filters.edges, filters.cluster]);
  const [choiceCounts, setChoiceCounts] = useState<FilterCounts | undefined>(undefined);
  /** What `choiceCounts` was last counted for. */
  const counted = useRef<Visibility | undefined>(undefined);
  const countChoices = (): void => {
    counted.current = visibility;
    setChoiceCounts(view && visibility ? filterCounts(view, filters, visibility) : undefined);
  };
  // A graph just come is counted before its bars are painted: the counts make them taller, which
  // would shrink the canvas, and draw the graph a second time, a frame later.
  useLayoutEffect(() => {
    if (view) countChoices();
  }, [view]);
  // Then counted after the frame that shows a click (effects run once the page is painted): what
  // each choice holds can wait for the next frame, the graph cannot.
  useEffect(() => {
    if (!visibility || counted.current !== visibility) countChoices();
  }, [visibility]);

  // Hidden in the frame the click asked for: layout effects run before the browser paints.
  useLayoutEffect(() => {
    if (!view || !visibility) return;
    visible.current = { view, visibility };
    if (given.current === view) renderer.current?.setVisibility(visibility.nodes, visibility.edges);
  }, [visibility]);

  /** Whether the graph to draw is on screen, where the camera can find its subjects. */
  const showing = (): boolean => renderer.current !== undefined && shown.current !== undefined && shown.current === drawn.current?.view;

  /** Frees the renderer, if there is one, and what it drew. */
  const killRenderer = (): void => {
    renderer.current?.kill();
    renderer.current = undefined;
    given.current = undefined;
    shown.current = undefined;
  };

  /** Shows why the graph cannot be drawn: here, out of reach of the view's error boundary, which sees only rendering. */
  const fail = (error: unknown): void => {
    drawn.current = undefined;
    if (error instanceof WebGLUnavailable) {
      void client.current?.cancel();
      setStatus({ kind: 'no-webgl', reason: error.message });
    } else {
      setStatus({ kind: 'failed', message: error instanceof Error ? error.message : String(error) });
    }
  };

  /** Writes the chosen subject and the filters in the address, without a new entry in the history. */
  const writeAddress = (): void => {
    const hash = exploreHash({ subject: chosen.current, filters: filtering.current });
    if (location.hash !== hash) history.replaceState(history.state, '', hash);
  };

  /** Chooses `id` (or none), says so in the address, and moves the camera to it when `move`. */
  const choose = (id: string | undefined, move = false): void => {
    chosen.current = id;
    setSelected(id);
    writeAddress();
    renderer.current?.setSelected(id);
    if (id !== undefined && move) renderer.current?.focusNode(id);
  };

  /** Applies `next`: site, topic and edge type at once on the graph drawn, a new period by a new build. */
  const applyFilters = (next: FiltersInput, fromAddress = false): void => {
    const normal = normalFilters(next);
    const previous = filtering.current;
    if (sameFilters(previous, normal)) return;
    filtering.current = normal;
    setFilters(normal);
    // Read from the address, which already says so, and may name a subject not chosen yet.
    // Otherwise written once the page is idle: writing it took some 40 ms at the first click on
    // `large`, which the frame that shows the change does not need. Only if the owner is still in Explore.
    if (!fromAddress) {
      requestIdleCallback(
        () => {
          if (alive.current && location.hash.startsWith(hrefOf('explore'))) writeAddress();
        },
        { timeout: 1000 },
      );
    }
    if (!samePeriod(previous, normal) && client.current) {
      // Another period is another graph: the camera shows all of it.
      keepCamera.current = false;
      if (drawn.current) setUpdating(true);
      else setStatus({ kind: 'building', stage: 'reading' });
      client.current.build(buildFiltersOf(normal), handlers.current);
    }
  };

  /** Moves to the subject the address names, once the graph has its final places. */
  const flyIfAsked = (): void => {
    // Asked again once the graph is shown.
    if (!renderer.current || !showing()) return;
    const id = flyTo.current;
    if (id === undefined) {
      // Opened from the Map on one cluster: the camera frames it, once.
      if (frameCluster.current) renderer.current.fitShown();
      frameCluster.current = false;
      return;
    }
    flyTo.current = undefined;
    frameCluster.current = false;
    if (drawn.current?.view.nodes.some((candidate) => candidate.id === id)) choose(id, true);
    else choose(undefined);
  };

  /**
   * Gives the renderer the graph to draw, making the renderer first if there is none, in the
   * steps of `GraphRenderer.load`, each a task of its own: on `large`, all of them in one task
   * held the page's thread past BRIEF.md section 12's 500 ms (decision 5.6). Drawn once it has
   * its places; then said to be drawn (`onDrawn`).
   */
  const show = (): void => {
    const made = renderer.current;
    const next = drawn.current;
    if (!next) return;
    if (!made) {
      makeRenderer();
      return;
    }
    /** Runs `step` in a task of its own, unless the view was left, the renderer replaced, or another graph came: that one is shown in its turn. */
    const later = (step: () => void): void => {
      setTimeout(() => {
        if (!alive.current || renderer.current !== made || drawn.current !== next) return;
        try {
          step();
        } catch (error) {
          fail(error);
        }
      }, 0);
    };
    later(() => {
      // A first graph is shown whole; a rebuild keeps the camera, unless the period changed.
      const steps = made.load(next.view, given.current !== undefined && keepCamera.current);
      keepCamera.current = true;
      const step = (): void => {
        if (!steps.next().done) {
          later(step);
          return;
        }
        given.current = next.view;
        made.setSelected(chosen.current);
        if (visible.current?.view === next.view) made.setVisibility(visible.current.visibility.nodes, visible.current.visibility.edges);
        // The latest places, if any came meanwhile; else the next to come.
        if (next.xy) made.setPositions(next.xy);
      };
      step();
    });
  };

  /** The graph given is on screen: the status says so, and the camera moves where the address asks. */
  const onDrawn = (): void => {
    if (!alive.current || !given.current || given.current !== drawn.current?.view) return;
    shown.current = given.current;
    if (layoutFinal.current) flyIfAsked();
    setStatus({ kind: 'drawn' });
  };

  /**
   * Makes the renderer, with nothing to draw yet, then gives it the graph to draw if one has
   * come; or says why it cannot. Made as the tab opens, while the worker reads and builds, so that
   * compiling sigma's shaders is done by the time the graph comes (decision 5.6).
   */
  const makeRenderer = (): void => {
    if (making.current) return;
    making.current = true;
    Promise.all([loadRenderer(), pins.current ?? readPins()])
      .then(async (loaded) => {
        if (alive.current) await loaded[0].warmShaders();
        return loaded;
      })
      .then(([{ GraphRenderer }, saved]) => {
        const container = canvas.current;
        // Left while the renderer loaded, or made meanwhile.
        if (!alive.current || !container || renderer.current) return;
        renderer.current = GraphRenderer.blank(
          container,
          theme.peek(),
          {
            onZoom: setZoom,
            onDrawn,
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
        setZoom(1);
        setLost(false);
        show();
      })
      .catch((error: unknown) => {
        if (alive.current) fail(error);
      })
      .finally(() => {
        making.current = false;
      });
  };

  useEffect(() => {
    if (status.kind === 'no-webgl') return undefined;
    alive.current = true;
    pins.current = readPins();
    const graphs = new GraphClient({
      report: () => {
        // Shown by the view itself (onFailed), with its own Retry.
      },
    });
    client.current = graphs;
    /** A graph received in place of the one drawn, whose first positions have not arrived yet. */
    let pending: GraphView | undefined;
    handlers.current = {
      onProgress: (stage) => {
        // A rebuild leaves the last graph drawn until the new one comes.
        if (drawn.current) setUpdating(true);
        else setStatus({ kind: 'building', stage });
      },
      onGraph: (graph) => {
        setCounts(graph.counts);
        if (graph.nodes.length === 0) {
          killRenderer();
          drawn.current = undefined;
          setView(undefined);
          setStatus({ kind: 'empty' });
          return;
        }
        if (drawn.current) {
          // The last graph stays drawn until this one has its places.
          pending = graph;
          return;
        }
        // The first one: given to the renderer while the worker places it.
        drawn.current = { view: graph, xy: undefined };
        setView(graph);
        show();
      },
      onPositions: ({ xy, completed, total, final }) => {
        setLayout({ completed, total, final });
        layoutFinal.current = final;
        if (pending) {
          const graph = pending;
          pending = undefined;
          drawn.current = { view: graph, xy };
          setView(graph);
          show();
        } else if (drawn.current) {
          drawn.current.xy = xy;
          // A graph the renderer has not been given yet is given with the latest positions.
          if (given.current === drawn.current.view) renderer.current?.setPositions(xy);
        }
        if (final) flyIfAsked();
      },
      onDone: () => {
        setUpdating(false);
      },
      onFailed: (message) => {
        // Retry draws the graph anew.
        killRenderer();
        drawn.current = undefined;
        pending = undefined;
        setView(undefined);
        setUpdating(false);
        setStatus({ kind: 'failed', message });
      },
    };
    graphs.build(buildFiltersOf(filtering.current), handlers.current);
    makeRenderer();
    return () => {
      alive.current = false;
      graphs.dispose();
      client.current = undefined;
      killRenderer();
    };
    // Built once per visit to the tab, and again after a change of topic or of period.
  }, []);

  useEffect(() => {
    renderer.current?.setTheme(currentTheme);
  }, [currentTheme]);

  // The address can name other filters or another subject: Back, Forward, or a link.
  useEffect(() => {
    const follow = (): void => {
      // Leaving the tab, as by the panel's link to Focus: the address is the next view's, not to be rewritten.
      if (!location.hash.startsWith(hrefOf('explore'))) return;
      const state = stateOfHash(location.hash);
      if (!sameFilters(state.filters, filtering.current)) applyFilters(state.filters, true);
      const id = state.subject;
      if (id === chosen.current) return;
      if (id === undefined) choose(undefined);
      else if (layoutFinal.current && showing()) choose(id, true);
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
    killRenderer();
    if (drawn.current) makeRenderer();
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
  /** An empty graph because of the period, not of the archive. */
  const emptyPeriod = status.kind === 'empty' && hasPeriod(filters);
  /**
   * Whether there is a graph to draw, drawn or not yet. The bars above it take their room from
   * then on: once it is drawn, they would shrink its canvas, and sigma would draw it all again.
   */
  const arrived = status.kind === 'drawn' || (status.kind === 'building' && view !== undefined);
  const caps = arrived && counts !== undefined ? capsNote(counts) : '';

  return (
    <section class="explore" aria-label="Subject graph">
      <div class="graph-bar">
        <p class="graph-status" role="status">
          {status.kind === 'building' && STAGES[status.stage]}
          {status.kind === 'drawn' && counts !== undefined && summary(counts, hiding ? visibility : undefined)}
          {refining && (
            <span class="graph-progress">
              {' '}
              · Refining the layout{' '}
              <progress max={layout.total} value={layout.completed} aria-label="Layout" />
            </span>
          )}
          {status.kind === 'drawn' && updating && <span class="graph-updating"> · Updating the graph…</span>}
        </p>
        {arrived && (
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
        {status.kind === 'drawn' && (
          <button
            type="button"
            class="btn-secondary graph-save"
            onClick={() => {
              // The picture is what the view shows: the filters, the camera and the clusters' names.
              renderer.current
                ?.toPng()
                .then((blob) => { saveFile(blob, `wikitrace-graph-${dayStamp(Date.now())}.png`); })
                .catch((error: unknown) => {
                  showToast(`The picture could not be made: ${error instanceof Error ? error.message : String(error)}`, { kind: 'error' });
                });
            }}
          >
            Save as PNG
          </button>
        )}
      </div>
      {caps !== '' && <p class="graph-caps">{caps}</p>}
      {(arrived || emptyPeriod) && (
        <FilterBar
          view={view}
          filters={filters}
          counts={choiceCounts}
          shown={hiding ? visibility?.nodes : undefined}
          onFilters={applyFilters}
          onFind={(id) => { choose(id, true); }}
        />
      )}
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
            actions={<a class="btn-link" href={focusHash({ subject: node.id, steps: DEFAULT_STEPS })}>Focus on its surroundings</a>}
            onTopic={(topic) => changeTopic(node, topic)}
            onUnpin={() => { unpin(node.id); }}
          />
        )}
        {status.kind === 'drawn' && visibility?.shownNodes === 0 && (
          <div class="graph-none" role="note">
            <p>No subject passes these filters.</p>
            <button type="button" class="btn-secondary" onClick={() => { applyFilters({ from: filters.from, to: filters.to }); }}>
              Show every subject
            </button>
          </div>
        )}
        {emptyPeriod && (
          <EmptyState title="Nothing was read in this period" action={<button type="button" class="btn-primary" onClick={() => { applyFilters({ ...filters, from: undefined, to: undefined }); }}>Any time</button>}>
            <p>No visit to an article falls between these days. Choose other days, or show the whole archive.</p>
          </EmptyState>
        )}
        {status.kind === 'empty' && !emptyPeriod && (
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
