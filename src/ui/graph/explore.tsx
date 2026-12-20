// The Explore tab (BRIEF.md section 11, PLAN.md task 5.1): the subject graph, drawn by the
// renderer from what the graph worker sends. The view asks the worker for the graph, hands the
// renderer the graph and then each new set of positions, and says meanwhile what is happening:
// the build's stage, the layout's progress, a lost WebGL context, a failure with Retry.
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

import { useEffect, useRef, useState } from 'preact/hooks';
import type { GraphCounts } from '../../graph/build';
import type { GraphStage, GraphView } from '../../worker/protocol';
import { EmptyState } from '../empty';
import { hrefOf } from '../router';
import { theme } from '../theme';
import { GraphClient } from './client';
import type * as Renderer from './renderer';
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
  const [status, setStatus] = useState<Status>(() => (canDraw() ? { kind: 'building', stage: 'reading' } : { kind: 'no-webgl', reason: 'This browser has WebGL turned off.' }));
  const [layout, setLayout] = useState<Layout | undefined>(undefined);
  const [counts, setCounts] = useState<GraphCounts | undefined>(undefined);
  const [zoom, setZoom] = useState(1);
  const [lost, setLost] = useState(false);
  const currentTheme = theme.value;

  /** Draws the graph to draw, at its latest positions, in a new renderer; or says why it cannot. */
  const draw = (): void => {
    loadRenderer()
      .then(({ GraphRenderer }) => {
        const container = canvas.current;
        const last = drawn.current;
        // Left while the renderer loaded, or drawn meanwhile.
        if (!alive.current || !container || !last || renderer.current) return;
        renderer.current = GraphRenderer.create(container, last.view, last.xy, theme.peek(), {
          onZoom: setZoom,
          onContextLost: () => { setLost(true); },
          onContextRestored: () => { setLost(false); },
        });
        setZoom(1);
        setLost(false);
        setStatus({ kind: 'drawn' });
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
        onProgress: (stage) => { setStatus({ kind: 'building', stage }); },
        onGraph: (view) => {
          setCounts(view.counts);
          if (view.nodes.length === 0) {
            renderer.current?.kill();
            renderer.current = undefined;
            drawn.current = undefined;
            setStatus({ kind: 'empty' });
            return;
          }
          pending = view;
        },
        onPositions: ({ xy, completed, total, final }) => {
          setLayout({ completed, total, final });
          if (pending) {
            const view = pending;
            pending = undefined;
            drawn.current = { view, xy };
            if (renderer.current) {
              renderer.current.setGraph(view, xy);
              setStatus({ kind: 'drawn' });
            } else {
              draw();
            }
          } else if (drawn.current) {
            drawn.current.xy = xy;
            renderer.current?.setPositions(xy);
          }
        },
        onFailed: (message) => {
          // Retry draws the graph anew.
          renderer.current?.kill();
          renderer.current = undefined;
          drawn.current = undefined;
          pending = undefined;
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
    // Built once per visit to the tab; the period and the filters arrive with task 5.3.
  }, []);

  useEffect(() => {
    renderer.current?.setTheme(currentTheme);
  }, [currentTheme]);

  const retry = (): void => {
    setStatus({ kind: 'building', stage: 'reading' });
    client.current?.retry();
  };

  const redraw = (): void => {
    renderer.current?.kill();
    renderer.current = undefined;
    if (drawn.current) draw();
  };

  const refining = status.kind === 'drawn' && layout !== undefined && !layout.final && layout.total > 0;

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
      <div class="graph-stage">
        {/* Always in the page, and always with a size: sigma measures it on every frame. */}
        <div class="graph-canvas" ref={canvas} />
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
