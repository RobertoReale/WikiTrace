// The Focus tab (BRIEF.md section 11, PLAN.md task 5.5): one subject in the centre and its
// surroundings, the subjects one or two steps away, at most 150 with it, the heaviest kept and
// the others counted. Its panel is Explore's (panel.tsx), with the same reasons; the picture is
// drawn by Explore's renderer (renderer.ts).
//
// The worker builds the graph as for Explore, from the same cache, but sends none of its
// subjects; the view then asks it for one subject's surroundings at a time, chosen and placed
// there (src/graph/focus.ts): the page never builds or lays out anything (PLAN.md section 2,
// invariant 4).
//
// The subject and the steps are in the address (address.ts), so the panel, and later the
// Library and the popup, open Focus on a subject with a link. Moving to another subject, by a
// click on it, a connection in the panel or the list of neighbours, adds an entry to the browser's
// history: Back returns to the previous subject, by the browser's button or the view's own, which
// names it. Changing the steps replaces the entry.
//
// The subjects shown are also listed as text, the nearest first, so that the keyboard and a
// screen reader reach them as well as the mouse (BRIEF.md section 11).
//
// Leaving the tab unmounts the view, which terminates the worker and frees the renderer.

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { TopicId } from '../../core/types';
import type { GraphStage, FocusView as Neighbourhood } from '../../worker/protocol';
import type { FocusSteps } from '../../graph/focus';
import { archive } from '../archive';
import { EmptyState } from '../empty';
import { hrefOf } from '../router';
import { theme } from '../theme';
import { exploreHash, focusHash, focusStateOfHash, type FocusState } from './address';
import { GraphClient } from './client';
import { groupConnections } from './connections';
import { focusSummary, hiddenNote } from './focus-words';
import { SubjectPanel } from './panel';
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

type Status =
  | { kind: 'building'; stage: GraphStage }
  | { kind: 'ready' }
  | { kind: 'empty' }
  | { kind: 'failed'; message: string }
  | { kind: 'no-webgl'; reason: string };

const STAGES: Readonly<Record<GraphStage, string>> = {
  reading: 'Reading the archive…',
  building: 'Finding the connections…',
  clustering: 'Grouping the subjects…',
  placing: 'Placing the subjects…',
};

/** What Focus keeps in a history entry it adds: how many moves deep it is, and the subject Back returns to. */
interface FocusEntry {
  focusDepth: number;
  focusBack: string;
}

function entryOf(state: unknown): FocusEntry | undefined {
  if (typeof state !== 'object' || state === null) return undefined;
  const { focusDepth, focusBack } = state as Partial<FocusEntry>;
  return typeof focusDepth === 'number' && focusDepth > 0 && typeof focusBack === 'string' ? { focusDepth, focusBack } : undefined;
}

/** A subject's surroundings as received, for the subject and steps asked. */
interface Shown {
  subject: string;
  steps: FocusSteps;
  /** Null when the graph has no such subject. */
  focus: Neighbourhood | null;
}

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
}

function Neighbours({ focus, onMove }: { focus: Neighbourhood; onMove: (id: string) => void }) {
  const rings = [1, 2].map((ring) => focus.graph.nodes.filter((_, i) => focus.rings[i] === ring));
  const total = rings.reduce((sum, nodes) => sum + nodes.length, 0);
  if (total === 0) return null;
  return (
    <details class="focus-list">
      <summary>{`List the ${plural(total, 'neighbour', 'neighbours')} shown`}</summary>
      {rings.map((nodes, k) =>
        nodes.length === 0 ? null : (
          <section key={k} class="focus-ring" aria-label={k === 0 ? 'One step away' : 'Two steps away'} data-steps={k + 1}>
            <h3>{`${k === 0 ? 'One step away' : 'Two steps away'} (${nodes.length.toLocaleString('en')})`}</h3>
            <ul>
              {nodes.map((node) => (
                <li key={node.id}>
                  <button type="button" class="btn-link" data-subject={node.id} onClick={() => { onMove(node.id); }}>
                    {node.label}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ),
      )}
    </details>
  );
}

export function FocusView() {
  const initial = useMemo(() => focusStateOfHash(location.hash), []);
  const canvas = useRef<HTMLDivElement>(null);
  const renderer = useRef<Renderer.GraphRenderer | undefined>(undefined);
  const client = useRef<GraphClient | undefined>(undefined);
  /** Whether the view is still in the page: the renderer loads asynchronously. */
  const alive = useRef(true);
  /** The surroundings to draw, for a renderer made after they came. */
  const drawn = useRef<Neighbourhood | undefined>(undefined);
  const [address, setAddress] = useState<FocusState>(initial);
  /** The address, for the renderer's callbacks, which outlive a render. */
  const current = useRef<FocusState>(initial);
  const [entry, setEntry] = useState<FocusEntry | undefined>(() => entryOf(history.state));
  const [status, setStatus] = useState<Status>(() => (canDraw() ? { kind: 'building', stage: 'reading' } : { kind: 'no-webgl', reason: 'This browser has WebGL turned off.' }));
  /** Raised with each graph the worker sends: each one is asked again for the subject's surroundings. */
  const [graphs, setGraphs] = useState(0);
  const [shown, setShown] = useState<Shown | undefined>(undefined);
  const [zoom, setZoom] = useState(1);
  const [lost, setLost] = useState(false);
  /** A rebuild under way, after a change of topic, while the last picture stays. */
  const [updating, setUpdating] = useState(false);
  const currentTheme = theme.value;

  const focus = shown?.focus ?? undefined;
  const centre = focus?.graph.nodes[0];

  /** Moves to the subject `id`, in a new entry of the history that Back leaves. */
  const moveTo = (id: string): void => {
    const here = current.current;
    if (id === here.subject) return;
    const next: FocusState = { subject: id, steps: here.steps };
    const back = drawn.current?.graph.nodes[0]?.label ?? here.subject ?? '';
    const state: FocusEntry = { focusDepth: (entryOf(history.state)?.focusDepth ?? 0) + 1, focusBack: back };
    history.pushState(state, '', focusHash(next));
    current.current = next;
    setAddress(next);
    setEntry(state);
  };

  const changeSteps = (steps: FocusSteps): void => {
    const next: FocusState = { ...current.current, steps };
    history.replaceState(history.state, '', focusHash(next));
    current.current = next;
    setAddress(next);
  };

  /** Draws the surroundings to draw in a new renderer; or says why it cannot. */
  const draw = (): void => {
    loadRenderer()
      .then(({ GraphRenderer }) => {
        const container = canvas.current;
        const last = drawn.current;
        if (!alive.current || !container || !last || renderer.current) return;
        renderer.current = GraphRenderer.create(
          container,
          last.graph,
          last.xy,
          theme.peek(),
          {
            onZoom: setZoom,
            onContextLost: () => { setLost(true); },
            onContextRestored: () => { setLost(false); },
            onClickNode: moveTo,
          },
          // Pins are places in Explore's layout, which Focus does not use.
          new Map(),
          { clusterNames: false, labelAll: true },
        );
        renderer.current.highlight(last.graph.nodes[0]?.id);
        setZoom(1);
        setLost(false);
      })
      .catch((error: unknown) => {
        if (!alive.current) return;
        drawn.current = undefined;
        if (error instanceof WebGLUnavailable) {
          client.current?.dispose();
          setStatus({ kind: 'no-webgl', reason: error.message });
        } else {
          setStatus({ kind: 'failed', message: error instanceof Error ? error.message : String(error) });
        }
      });
  };

  useEffect(() => {
    if (status.kind === 'no-webgl') return undefined;
    alive.current = true;
    loadRenderer().catch(() => {
      // Reported by `draw`, which loads it again.
    });
    const worker = new GraphClient({
      report: () => {
        // Shown by the view itself, with its own Retry.
      },
    });
    client.current = worker;
    let received = 0;
    worker.build(
      {},
      {
        onProgress: (stage) => {
          if (received === 0) setStatus({ kind: 'building', stage });
        },
        onGraph: (graph) => {
          received += 1;
          if (graph.counts.shownSubjects === 0) {
            setStatus({ kind: 'empty' });
            return;
          }
          setStatus({ kind: 'ready' });
          setGraphs(received);
        },
        onFailed: (message) => {
          setUpdating(false);
          setStatus({ kind: 'failed', message });
        },
      },
      { focus: true },
    );
    return () => {
      alive.current = false;
      worker.dispose();
      client.current = undefined;
      renderer.current?.kill();
      renderer.current = undefined;
    };
  }, []);

  // The subject's surroundings, from the worker, for each graph and each subject and steps asked.
  useEffect(() => {
    const { subject, steps } = address;
    if (graphs === 0 || subject === undefined) return undefined;
    let asked = true;
    void (client.current?.focus(subject, steps) ?? Promise.resolve(null)).then((answer) => {
      if (asked) setShown({ subject, steps, focus: answer });
    });
    return () => {
      asked = false;
    };
  }, [graphs, address.subject, address.steps]);

  // Drawn as they come: in the renderer there is, or in a new one.
  useEffect(() => {
    if (!shown) return;
    setUpdating(false);
    if (!shown.focus) {
      drawn.current = undefined;
      renderer.current?.kill();
      renderer.current = undefined;
      return;
    }
    drawn.current = shown.focus;
    if (renderer.current) {
      renderer.current.setGraph(shown.focus.graph, shown.focus.xy);
      renderer.current.highlight(shown.focus.graph.nodes[0]?.id);
    } else {
      draw();
    }
  }, [shown]);

  useEffect(() => {
    renderer.current?.setTheme(currentTheme);
  }, [currentTheme]);

  // Back, Forward, or a link to another subject.
  useEffect(() => {
    const follow = (): void => {
      if (!location.hash.startsWith(hrefOf('focus'))) return;
      const next = focusStateOfHash(location.hash);
      setEntry(entryOf(history.state));
      if (next.subject === current.current.subject && next.steps === current.current.steps) return;
      current.current = next;
      setAddress(next);
    };
    addEventListener('hashchange', follow);
    return () => {
      removeEventListener('hashchange', follow);
    };
  }, []);

  const groups = useMemo(() => (focus ? groupConnections(focus.graph.nodes[0]?.id ?? '', focus.connections, (id) => focus.names[id] ?? id) : []), [focus]);

  /** Saves the owner's topic for the subject in the centre, colours it at once, and rebuilds the graph with it. */
  const changeTopic = async (pages: readonly string[], id: string, topic: TopicId | undefined): Promise<void> => {
    await setSubjectTopic(await archive(), pages, topic);
    if (topic !== undefined) renderer.current?.setNodeTopic(id, topic);
    setUpdating(true);
    client.current?.retry();
  };

  const retry = (): void => {
    setStatus({ kind: 'building', stage: 'reading' });
    client.current?.retry();
  };

  const redraw = (): void => {
    renderer.current?.kill();
    renderer.current = undefined;
    if (drawn.current) draw();
  };

  const ready = status.kind === 'ready';
  /** Answered for the subject and steps in the address: until then, the last picture stays. */
  const answered = shown !== undefined && shown.subject === address.subject;
  const drawing = ready && focus !== undefined && centre !== undefined;
  const hidden = focus ? hiddenNote(focus) : '';

  return (
    <section class="explore focus" aria-label="Focus">
      <div class="graph-bar">
        <button type="button" class="btn-secondary focus-back" disabled={!entry} aria-label={entry ? `Back to ${entry.focusBack}` : 'Back to the previous subject'} onClick={() => { history.back(); }}>
          {entry ? `← ${entry.focusBack}` : '← Back'}
        </button>
        <p class="graph-status" role="status">
          {status.kind === 'building' && STAGES[status.stage]}
          {drawing && (
            <>
              <strong class="focus-centre">{centre.label}</strong>
              {` · ${focusSummary(focus, shown?.steps ?? address.steps)}`}
            </>
          )}
          {drawing && updating && <span class="graph-updating"> · Updating the graph…</span>}
        </p>
        {ready && address.subject !== undefined && (
          <fieldset class="focus-steps">
            <legend>Reach</legend>
            {([1, 2] as const).map((steps) => (
              <label key={steps}>
                <input type="radio" name="focus-steps" value={steps} checked={address.steps === steps} onChange={() => { changeSteps(steps); }} />
                {steps === 1 ? 'One step' : 'Two steps'}
              </label>
            ))}
          </fieldset>
        )}
        {drawing && (
          <div class="graph-camera" role="group" aria-label="Camera">
            <button type="button" class="btn-secondary" aria-label="Zoom in" onClick={() => renderer.current?.zoomIn()}>
              +
            </button>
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
      {drawing && hidden !== '' && <p class="graph-caps focus-hidden">{hidden}</p>}
      {lost && drawing && (
        <div class="graph-notice" role="alert">
          <span>The browser took the graphics away from the graph; it is being drawn again.</span>
          <button type="button" class="btn-secondary" onClick={redraw}>
            Redraw now
          </button>
        </div>
      )}
      <div class={drawing ? 'graph-stage with-panel' : 'graph-stage'}>
        {/* Always in the page, and always with a size: sigma measures it on every frame. */}
        <div class="graph-canvas" ref={canvas} />
        {drawing && (
          <SubjectPanel
            node={centre}
            connections={{ kind: 'known', groups }}
            pinned={false}
            onMove={moveTo}
            actions={<a class="btn-link" href={exploreHash({ subject: centre.id, filters: {} })}>Show in Explore</a>}
            onTopic={(topic) => changeTopic(centre.pages, centre.id, topic)}
            onUnpin={() => {
              // Nothing is pinned in Focus.
            }}
          />
        )}
        {ready && address.subject === undefined && (
          <EmptyState title="Choose a subject to focus on" action={<a class="btn-primary" href={hrefOf('explore')}>Open Explore</a>}>
            <p>Focus shows one subject and its surroundings, one or two steps away.</p>
            <p>In Explore, open a subject&rsquo;s panel and choose &ldquo;Focus on its surroundings&rdquo;.</p>
          </EmptyState>
        )}
        {ready && answered && shown.focus === null && (
          <EmptyState title="This subject is not in the graph" action={<a class="btn-primary" href={hrefOf('explore')}>Open Explore</a>}>
            <p>It may have been removed, or be beyond the subjects the graph shows.</p>
          </EmptyState>
        )}
        {status.kind === 'empty' && (
          <EmptyState title="Nothing to draw yet" action={<a class="btn-primary" href={hrefOf('import')}>Import your history</a>}>
            <p>Subjects appear here once you have read articles on Wikipedia, Treccani or Il Post.</p>
          </EmptyState>
        )}
        {status.kind === 'no-webgl' && (
          <EmptyState title="The graph cannot be drawn here" action={<a class="btn-primary" href={hrefOf('library')}>Open the Library</a>}>
            <p>Focus draws with WebGL, which this browser does not give: {status.reason}</p>
            <p>The Library lists the same subjects and pages.</p>
          </EmptyState>
        )}
        {status.kind === 'failed' && (
          <EmptyState title="The graph could not be built" action={<button type="button" class="btn-primary" onClick={retry}>Retry</button>}>
            <p class="boundary-message">{status.message}</p>
          </EmptyState>
        )}
      </div>
      {drawing && <Neighbours focus={focus} onMove={moveTo} />}
    </section>
  );
}
