// The graph on screen (BRIEF.md sections 11 and 12, PLAN.md task 5.1). This is the only file that
// knows sigma: the views hand it the worker's graph and positions and call its few methods.
//
// Sigma 4 draws nodes, edges and labels with WebGL 2. Its styles say how attributes become
// pictures; they use only attribute bindings and plain values, because a style function makes
// sigma assume that anything may depend on anything and re-evaluate every node on every move,
// while with bindings new positions take its fast path (`moveNodes`). That is how the worker's
// positions, four times a second during a layout, move the drawn graph without rebuilding it.
//
// Labels come by importance and zoom: sigma labels the biggest subject of each cell of a grid,
// and only subjects drawn at least `LABEL_FROM_PX` wide, so zooming in brings more of them.
// Zoomed out, clusters' names are written over the graph instead, as page text in a layer of
// their own: a few dozen elements placed once a frame (drawing.ts), never redrawn by hand.
//
// A lost WebGL context is restored by sigma itself, which asks the browser for it back and then
// rebuilds what it had on the GPU; the renderer tells the view, which says so meanwhile. Without
// WebGL 2 there is no renderer: `GraphRenderer.create` throws `WebGLUnavailable` (webgl.ts).
//
// Sigma is about 900 KB of code, so this module is loaded only when a view draws, with `import()`:
// a page that only reads the archive, or runs the graph worker, never evaluates it.
//
// Asking why (PLAN.md task 5.2): hovering a subject, or choosing one, fades every subject and
// edge outside its neighbourhood, through a state of sigma's own (`isFaded`) that the styles
// read, so no style becomes a function. Clicking a subject tells the view, which opens its panel.
// Dragging a subject pins it where it is dropped: the view saves the pin, and the worker's
// positions no longer move it.
//
// Filters (PLAN.md task 5.3): the view says which subjects and edges to show, and the renderer
// hides the rest through sigma's `isHidden` state, without rebuilding the graph.
//
// Focus (PLAN.md task 5.5) draws one subject's surroundings with the same renderer, every subject
// labelled, its centre marked (`highlight`), and no clusters' names (`RendererOptions`).
//
// Speed (PLAN.md task 5.6): Explore makes its renderer with `blank` before there is a graph, after
// `warmShaders`, and gives it the graph by `load`, over three tasks, drawn once it has its places:
// on `large` no task of the page's thread then holds it for long (docs/performance.md).

import Graph from 'graphology';
import Sigma, { DEFAULT_STYLES } from 'sigma';
import { DEFAULT_EDGE_PRIMITIVES, DEFAULT_NODE_PRIMITIVES, generateEdgeProgram, generateNodeProgram } from 'sigma/primitives';
import { pathLine } from 'sigma/rendering';
import type { PageTopic } from '../../core/topics';
import { EDGE_TYPES, type EdgeCounts, type EdgeType } from '../../graph/build';
import type { GraphView } from '../../worker/protocol';
import type { Theme } from '../theme';
import { CLUSTER_NAMES_FROM_RATIO, clusterCentres, edgeSize, NAMED_CLUSTER_MIN_SIZE, nodeSize, placeClusterNames, type NameCandidate } from './drawing';
import { PALETTES, type GraphPalette } from './palette';
import type { Pin, Pins } from './pins';
import { canDraw, WebGLUnavailable } from './webgl';

/** A subject is labelled once it is drawn at least this wide, in pixels: the most visited at once, the rest as you zoom in. */
export const LABEL_FROM_PX = 9;
/** How far the camera may zoom in and out, as sigma's ratio: 1 shows the whole graph. */
const MIN_RATIO = 0.02;
const MAX_RATIO = 3;
/** One click on Zoom in or Zoom out. */
const ZOOM_FACTOR = 1.6;
const CAMERA_MS = 250;
/** Moving to a subject zooms in at least this far (sigma's ratio), so that its neighbours can be read. */
const FOCUS_RATIO = 0.35;
const FOCUS_MS = 400;

/** How long a camera move glides: not at all when the system asks for less motion (PLAN.md task 7.1). */
function glide(ms: number): number {
  return matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : ms;
}

/** The room around the subjects `fitShown` frames, as a factor of their extent. */
const FIT_ROOM = 1.3;
/** The least extent `fitShown` frames, so that a cluster of a few subjects close together is not blown up. */
const FIT_LEAST = 0.1;

interface NodeAttributes {
  x: number;
  y: number;
  size: number;
  label: string;
  topic: PageTopic;
  /** Index in `GraphView.nodes`, the order of the worker's positions. */
  index: number;
}

interface EdgeAttributes {
  size: number;
  /** The edge's type; `type` is a name sigma keeps for itself. */
  kind: EdgeType;
}

type SubjectGraph = Graph<NodeAttributes, EdgeAttributes>;

/** A state of sigma's own, on subjects and edges: set back, outside the neighbourhood of the subject hovered or chosen. */
interface FadeState {
  isFaded: boolean;
}

/** The graph's own attributes, none here: graphology's default, named without importing its types package. */
type GraphAttributes = SubjectGraph extends Graph<NodeAttributes, EdgeAttributes, infer G> ? G : never;

type SubjectSigma = Sigma<NodeAttributes, EdgeAttributes, GraphAttributes, FadeState, FadeState>;

/** Sigma 4.1.2's private method that indexes every edge of its graph, which `load` calls a task after the subjects. */
interface SigmaIndexing {
  addAllEdges(): void;
}

export interface RendererEvents {
  /** A subject was clicked (not dragged). */
  onClickNode?(id: string): void;
  /** A subject was dragged and dropped at `pin`, in the layout's coordinates. */
  onPinned?(id: string, pin: Pin): void;
  /** The camera moved: `zoom` is 1 for the whole graph, 2 for twice as close. */
  onZoom?(zoom: number): void;
  /** The graph last given by `setGraph` is on screen: told once for each, in a task of its own. */
  onDrawn?(): void;
  /** The browser took the WebGL context away; the picture is gone until it is restored. */
  onContextLost?(): void;
  /** The context is back and the picture with it. */
  onContextRestored?(): void;
}

/** A value for a subject that is hovered or chosen, and another for the rest; a list of states in sigma means all of them. */
function hoveredOr<T>(then: T, otherwise: T) {
  return { whenState: 'isHovered' as const, then, else: { whenState: 'isHighlighted' as const, then, else: otherwise } };
}

function stylesOf(palette: GraphPalette) {
  return {
    nodes: [
      DEFAULT_STYLES.nodes,
      {
        color: { whenState: 'isFaded' as const, then: palette.fadedNode, else: { attribute: 'topic', dict: palette.topics, defaultValue: palette.topics.unsorted } },
        labelColor: palette.label,
        // The chosen subject is labelled as a hovered one is; faded ones are not labelled.
        labelVisibility: { whenState: 'isFaded' as const, then: 'hidden' as const, else: hoveredOr<'visible' | 'auto'>('visible', 'auto') },
        backdropVisibility: hoveredOr<'visible' | 'hidden'>('visible', 'hidden'),
        depth: hoveredOr<'topNodes' | 'nodes'>('topNodes', 'nodes'),
        // Behind a hovered subject's label: the default is white, which hides light text.
        backdropColor: palette.background,
        cursor: 'pointer',
      },
    ],
    edges: [
      DEFAULT_STYLES.edges,
      { color: { whenState: 'isFaded' as const, then: palette.fadedEdge, else: { attribute: 'kind', dict: palette.edges, defaultValue: palette.edges.link } } },
    ],
  };
}

/**
 * What sigma compiles shaders for: its defaults, less the path of an edge that loops on one
 * subject, which the graph never has (build.ts drops an edge whose ends are one subject). Each
 * path is compiled into every edge program: with the loop, linking them took some 440 ms of the
 * page's thread on a cold GPU cache, without it some 130 ms (decision 5.6).
 */
const PRIMITIVES = {
  nodes: DEFAULT_NODE_PRIMITIVES,
  edges: { ...DEFAULT_EDGE_PRIMITIVES, paths: [pathLine()] },
};

const NO_EDGES: EdgeCounts = { trail: 0, link: 0, about: 0, shared: 0 };

/** What a renderer made by `blank` holds until it is given a graph. */
const NOTHING: GraphView = {
  nodes: [],
  edges: { source: new Uint32Array(0), target: new Uint32Array(0), type: new Uint8Array(0), weight: new Float32Array(0) },
  clusters: [],
  counts: {
    subjects: 0,
    shownSubjects: 0,
    otherPages: 0,
    edgesFound: NO_EDGES,
    edgesOfHiddenSubjects: NO_EDGES,
    edgesPruned: NO_EDGES,
    edgesOverCap: NO_EDGES,
    edgesShown: NO_EDGES,
  },
};

const NO_POSITIONS = new Float32Array(0);

function nextTask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Compiles sigma's shaders ahead of a renderer, those of the subjects and those of the edges in a
 * task each. Sigma compiles its fourteen programs in its constructor, waiting for each: some 0.33 s
 * of the page's thread that cannot be split, 0.4 to 0.7 s with what is around it. The browser
 * keeps what it compiled for any context that asks for the same, so after this the constructor
 * finds them made (decision 5.6). If it cannot, nothing is lost but the head start.
 */
export async function warmShaders(): Promise<void> {
  await nextTask();
  const gl = document.createElement('canvas').getContext('webgl2', { antialias: false, depth: true });
  if (!gl) return;
  // Asked for its settings only as it draws, which these programs never do.
  const nobody = undefined as unknown as Sigma;
  try {
    generateNodeProgram(gl, null, nobody, PRIMITIVES.nodes, true);
    await nextTask();
    generateEdgeProgram(gl, null, nobody, PRIMITIVES.edges, true, PRIMITIVES.nodes);
    await nextTask();
  } catch (error) {
    console.warn('The shaders could not be compiled ahead', error);
  } finally {
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

const SETTINGS = {
  // Sizes in pixels, growing with the square root of the zoom, rather than in graph units.
  itemSizesReference: 'screen',
  enableCameraRotation: false,
  enableCameraMouseRotation: false,
  labelRenderedSizeThreshold: LABEL_FROM_PX,
  labelGridCellSize: 120,
  minCameraRatio: MIN_RATIO,
  maxCameraRatio: MAX_RATIO,
  minEdgeThickness: 0.6,
  stagePadding: 24,
  enableNodeDrag: true,
} as const;

/** Each edge's key in the graph: its index in the view. */
function edgeKeysOf(view: GraphView): string[] {
  return Array.from({ length: view.edges.source.length }, (_, e) => String(e));
}

/** `view` made into sigma's graph, its subjects at the positions `xy`, the pinned ones at their pins. */
function graphOf(view: GraphView, xy: Float32Array, pins: Pins): SubjectGraph {
  const graph: SubjectGraph = new Graph({ type: 'mixed', multi: true, allowSelfLoops: true });
  view.nodes.forEach((node, index) => {
    const pin = pins.get(node.id);
    graph.addNode(node.id, {
      x: pin?.x ?? xy[2 * index] ?? 0,
      y: pin?.y ?? xy[2 * index + 1] ?? 0,
      size: nodeSize(node.visits),
      label: node.label,
      topic: node.topic,
      index,
    });
  });
  const { source, target, type, weight } = view.edges;
  for (let e = 0; e < source.length; e++) {
    const start = view.nodes[source[e] ?? -1]?.id;
    const end = view.nodes[target[e] ?? -1]?.id;
    const kind = EDGE_TYPES[type[e] ?? -1];
    if (start === undefined || end === undefined || kind === undefined) continue;
    const attributes: EdgeAttributes = { size: edgeSize(weight[e] ?? 0), kind };
    // `shared` is the only edge with no direction; the others are drawn alike, without arrows.
    if (kind === 'shared') graph.addUndirectedEdgeWithKey(String(e), start, end, attributes);
    else graph.addDirectedEdgeWithKey(String(e), start, end, attributes);
  }
  return graph;
}

export interface RendererOptions {
  /**
   * Whether clusters' names are written over the graph while zoomed out; by default they are.
   * Focus leaves them out (PLAN.md task 5.5): its subjects are few, labelled, and placed in
   * rings around one subject, not by cluster.
   */
  clusterNames?: boolean;
  /**
   * Whether every subject may be labelled, however small it is drawn, as space allows; by default
   * only those drawn `LABEL_FROM_PX` wide. Focus's subjects are few, and are there to be read.
   */
  labelAll?: boolean;
}

export class GraphRenderer {
  private readonly sigma: SubjectSigma;
  private readonly names: HTMLElement;
  private readonly spans: HTMLSpanElement[] = [];
  private readonly resizing: ResizeObserver;
  private view: GraphView;
  /** The worker's latest positions, where an unpinned subject goes back to. */
  private xy: Float32Array;
  private pins: Map<string, Pin>;
  private clusterOf: Uint32Array;
  /** x then y of each cluster's centre, in graph coordinates. */
  private centres: Float64Array;
  private hovered: string | undefined;
  private selected: string | undefined;
  /** The subject whose neighbourhood is shown, if any: the hovered one, else the chosen one. */
  private focused: string | undefined;
  /** Which subjects and edges the filters show, by index in the view (1 shown); undefined: all of them. */
  private shownNodes: Uint8Array | undefined;
  private shownEdges: Uint8Array | undefined;
  /** Each edge's key, its index (graphOf), made with each graph rather than at every click of a filter. */
  private edgeKeys: string[];
  /** A drag just ended: the click that the browser sends with its mouse-up is no click on the subject. */
  private dropped = false;
  private lost = false;
  private killed = false;
  /** Whether sigma draws nothing for now: it holds a graph whose places are not known yet (`hold`). */
  private held = false;
  /** Whether the graph last given has not been on screen yet. */
  private undrawn = false;
  /** Counts the graphs given: a `load` given another graph after it stops. */
  private loads = 0;
  /** Whether the graph given has its places: from `setGraph`, or from `setPositions` after a `load`. */
  private placed = false;
  /** Whether sigma has indexed the subjects of the graph given but not its edges yet (`load`). */
  private edgesLater = false;
  /** Whether clusters' names are written over the graph (`RendererOptions.clusterNames`). */
  private readonly clusterNames: boolean;
  /** The subject marked by `highlight`, if any. */
  private highlighted: string | undefined;
  /** The theme drawn, whose background a picture of the graph is painted on (`toPng`). */
  private theme: Theme;

  /**
   * Draws `view` at the positions `xy` (x then y of each node, in the order of `view.nodes`) inside
   * `container`, which must have a size. Throws `WebGLUnavailable` when there is nothing to draw with.
   */
  static create(container: HTMLElement, view: GraphView, xy: Float32Array, theme: Theme, events: RendererEvents = {}, pins: Pins = new Map(), options: RendererOptions = {}): GraphRenderer {
    if (!canDraw()) throw new WebGLUnavailable('This browser has WebGL turned off.');
    return new GraphRenderer(container, view, xy, theme, events, pins, options);
  }

  /**
   * A renderer with nothing to draw yet, which `load` gives a graph. Making one compiles sigma's
   * shaders, the costliest part of a renderer that does not grow with the graph: Explore makes it
   * while the worker builds, so that a graph, when it comes, costs the page's thread only the work
   * of its own size (decision 5.6). It does not ask `canDraw` first, as `create` does: that makes a
   * WebGL context of its own, some 50 ms in the one task that already compiles every shader, and
   * the view asked as the tab opened. Without WebGL, sigma's own failure throws `WebGLUnavailable`.
   */
  static blank(container: HTMLElement, theme: Theme, events: RendererEvents = {}, pins: Pins = new Map(), options: RendererOptions = {}): GraphRenderer {
    return new GraphRenderer(container, NOTHING, NO_POSITIONS, theme, events, pins, options);
  }

  private constructor(
    private readonly container: HTMLElement,
    view: GraphView,
    xy: Float32Array,
    theme: Theme,
    private readonly events: RendererEvents,
    pins: Pins,
    options: RendererOptions,
  ) {
    this.clusterNames = options.clusterNames ?? true;
    this.theme = theme;
    this.view = view;
    this.xy = xy;
    this.edgeKeys = edgeKeysOf(view);
    this.pins = new Map(pins);
    this.clusterOf = Uint32Array.from(view.nodes, (node) => node.cluster);
    this.centres = clusterCentres(xy, this.clusterOf, view.clusters.length);
    try {
      this.sigma = new Sigma(graphOf(view, xy, this.pins), container, {
        primitives: PRIMITIVES,
        styles: stylesOf(PALETTES[theme]),
        settings: options.labelAll === true ? { ...SETTINGS, labelRenderedSizeThreshold: 0 } : SETTINGS,
        customNodeState: { isFaded: false },
        customEdgeState: { isFaded: false },
      });
    } catch (error) {
      // Sigma may have left half its layers behind.
      container.replaceChildren();
      throw new WebGLUnavailable(error instanceof Error ? error.message : String(error));
    }
    this.names = this.sigma.createLayer('cluster-names', 'div', { style: { inset: '0', pointerEvents: 'none', overflow: 'hidden' } });
    this.names.setAttribute('aria-hidden', 'true');
    this.sigma.on('afterRender', () => {
      this.placeNames();
      if (!this.undrawn) return;
      this.undrawn = false;
      // In a task of its own: the first frame of a large graph is work enough for one.
      setTimeout(() => {
        if (!this.killed) this.events.onDrawn?.();
      }, 0);
    });
    if (options.labelAll === true) {
      // Sigma 4.1.2 lays out a frame's labels before it makes the glyphs they need, so the labels
      // of the first frame are drawn empty until something lays them out again: in Explore, the
      // worker's next positions; in Focus, with its one set of positions, nothing (decision 5.5).
      // Laid out again once, after the first frame: cheap for Focus's 150 subjects.
      this.sigma.once('afterRender', () => {
        requestAnimationFrame(() => {
          if (!this.killed) this.sigma.refresh();
        });
      });
    }
    this.sigma.on('webglContextLost', () => {
      this.lost = true;
      this.names.hidden = true;
      this.events.onContextLost?.();
    });
    this.sigma.on('webglContextRestored', () => {
      this.lost = false;
      this.names.hidden = false;
      this.events.onContextRestored?.();
    });
    this.sigma.getCamera().on('updated', (state) => {
      this.events.onZoom?.(1 / state.ratio);
    });
    this.sigma.on('enterNode', ({ node }) => {
      this.hovered = node;
      this.showNeighbourhood();
    });
    this.sigma.on('leaveNode', () => {
      this.hovered = undefined;
      this.showNeighbourhood();
    });
    this.sigma.on('clickNode', ({ node }) => {
      if (this.dropped) return;
      this.events.onClickNode?.(node);
    });
    this.sigma.on('nodeDragStart', () => {
      this.dropped = false;
    });
    this.sigma.on('nodeDragEnd', ({ node }) => {
      const graph = this.sigma.getGraph();
      if (!graph.hasNode(node)) return;
      const pin = { x: graph.getNodeAttribute(node, 'x'), y: graph.getNodeAttribute(node, 'y') };
      this.pins.set(node, pin);
      this.dropped = true;
      // The browser's click follows the mouse-up in the same task; anything after it is a new click.
      setTimeout(() => {
        this.dropped = false;
      }, 0);
      this.events.onPinned?.(node, pin);
    });
    // Sigma follows the window's size; the view's own can change without it.
    this.resizing = new ResizeObserver(() => {
      if (!this.killed) this.sigma.scheduleRender();
    });
    this.resizing.observe(container);
  }

  /** Whether the WebGL context is lost and not yet restored. */
  get contextLost(): boolean {
    return this.lost;
  }

  /** Moves every node to `xy`, in the order of the graph's nodes, without rebuilding anything; pinned ones to their pins, dragged ones stay. */
  setPositions(xy: Float32Array): void {
    if (this.killed || xy.length !== this.view.nodes.length * 2) return;
    this.xy = xy;
    this.placed = true;
    this.sigma.getGraph().updateEachNodeAttributes(
      (key, attributes) => {
        if (this.sigma.getNodeState(key).isDragged) return attributes;
        // A pin made after the graph was made into sigma's (`load`) places its subject too.
        const pin = this.pins.get(key);
        attributes.x = pin?.x ?? xy[2 * attributes.index] ?? attributes.x;
        attributes.y = pin?.y ?? xy[2 * attributes.index + 1] ?? attributes.y;
        return attributes;
      },
      { attributes: ['x', 'y'] },
    );
    this.updateCentres();
    this.release();
  }

  /**
   * Keeps sigma from drawing until `release`. Sigma 4.1.2 draws a graph as soon as it is given,
   * in the same task as it indexes it, and has no way to be asked not to: its own `render` is
   * stood in for meanwhile (decision 5.6).
   */
  private hold(): void {
    this.held = true;
    (this.sigma as unknown as { render?: () => void }).render = () => {
      // Drawn by `release`.
    };
  }

  /** Lets sigma draw again, from the next frame, once the graph given has its places. */
  private release(): void {
    if (!this.held || !this.placed) return;
    this.held = false;
    delete (this.sigma as unknown as { render?: () => void }).render;
    // Drawn here rather than by sigma's own schedule, which takes a frame held for one still to come.
    requestAnimationFrame(() => {
      if (!this.killed && !this.held) this.sigma.refresh({ partialGraph: {}, skipIndexation: true });
    });
  }

  /** Each cluster's centre among its subjects shown: a cluster the filters hide whole has none, and no name. */
  private updateCentres(): void {
    const shown = this.shownNodes;
    // An index past the last cluster counts for none.
    const clusterOf = shown ? this.clusterOf.map((c, i) => (shown[i] === 1 ? c : this.view.clusters.length)) : this.clusterOf;
    this.centres = clusterCentres(this.xy, clusterOf, this.view.clusters.length);
  }

  /**
   * Draws another graph in place of this one, at the positions `xy`, from the next frame. Shows
   * all of it, unless `keepCamera`: then the camera stays where the owner left it. For a graph
   * of Focus's size; Explore's is given by `load`.
   */
  setGraph(view: GraphView, xy: Float32Array, keepCamera = false): void {
    if (this.killed) return;
    this.loads++;
    this.install(view, xy, graphOf(view, xy, this.pins), keepCamera);
    this.placed = true;
    this.release();
  }

  /**
   * Takes `view` in place of this graph in three steps, which the caller runs a task apart: made
   * into sigma's graph, some 0.1 to 0.25 s of the page's thread on `large`; its subjects indexed by
   * sigma; then its edges, some 0.1 to 0.3 s. In one task, with the message that brought the graph,
   * they held the thread past BRIEF.md section 12's 500 ms, and sigma's indexing alone came near
   * it on a busy machine (decision 5.6). It is drawn once `setPositions` has given
   * its places, from the next frame; until then what was drawn stays on screen, but does not
   * follow the camera. Shows all of it, unless `keepCamera`. Another graph given meanwhile ends
   * the steps.
   */
  *load(view: GraphView, keepCamera = false): Generator<undefined, void, undefined> {
    if (this.killed) return;
    const load = ++this.loads;
    const graph = graphOf(view, NO_POSITIONS, this.pins);
    yield;
    if (this.ended(load)) return;
    this.install(view, NO_POSITIONS, graph, keepCamera, true);
    this.placed = false;
    yield;
    if (this.ended(load)) return;
    this.edgesLater = false;
    (this.sigma as unknown as SigmaIndexing).addAllEdges();
    this.settle(view, graph);
  }

  /** Whether the `load` counted `load` is over: the renderer was killed, or given another graph since. */
  private ended(load: number): boolean {
    return this.killed || this.loads !== load;
  }

  /** Hands sigma `graph`, `view`'s, held from drawing until `release`. */
  private install(view: GraphView, xy: Float32Array, graph: SubjectGraph, keepCamera: boolean, edgesLater = false): void {
    this.view = view;
    this.xy = xy;
    this.clusterOf = Uint32Array.from(view.nodes, (node) => node.cluster);
    this.centres = clusterCentres(xy, this.clusterOf, view.clusters.length);
    const camera = this.sigma.getCamera().getState();
    // Unmarked before it goes, in case sigma keeps a state by the subject's id.
    this.highlight(undefined);
    this.hold();
    this.undrawn = true;
    // Sigma indexes a graph given all at once, in `refresh`: its edges are left to `load`'s next
    // step by standing in for the private method that indexes them all, which that step then calls.
    const indexing = this.sigma as unknown as SigmaIndexing;
    this.edgesLater = edgesLater;
    if (edgesLater) {
      indexing.addAllEdges = () => {
        // Indexed by `load`.
      };
    }
    try {
      this.sigma.setGraph(graph);
    } finally {
      if (edgesLater) delete (indexing as Partial<SigmaIndexing>).addAllEdges;
    }
    // Sigma 4.1.2's `setGraph` leaves its node-drag manager on the old graph, so a drag after a
    // rebuild moved a node nobody draws (decision 5.2). Pointed at the new one while that lasts.
    const internals = (this.sigma as unknown as { internals?: { dragManager?: { graph?: unknown } } }).internals;
    if (internals?.dragManager && 'graph' in internals.dragManager) internals.dragManager.graph = graph;
    this.sigma.getCamera().setState(keepCamera ? camera : { x: 0.5, y: 0.5, ratio: 1, angle: 0 });
    if (!edgesLater) this.settle(view, graph);
  }

  /** The rest of `install`, once sigma has indexed the graph's edges. */
  private settle(view: GraphView, graph: SubjectGraph): void {
    if (this.hovered !== undefined && !graph.hasNode(this.hovered)) this.hovered = undefined;
    if (this.selected !== undefined && !graph.hasNode(this.selected)) this.selected = undefined;
    // A new graph starts with everything shown; the view filters it again.
    this.shownNodes = undefined;
    this.shownEdges = undefined;
    this.edgeKeys = edgeKeysOf(view);
    this.focused = undefined;
    this.showNeighbourhood(true);
  }

  /**
   * Shows only the subjects and edges whose index holds 1 in `nodes` and `edges` (PLAN.md task
   * 5.3), through sigma's own `isHidden` state. Only those whose visibility changes are touched,
   * so that a click in the legend on `large` is drawn in the next frame.
   */
  setVisibility(nodes: Uint8Array, edges: Uint8Array): void {
    if (this.killed || nodes.length !== this.view.nodes.length || edges.length !== this.view.edges.source.length) return;
    const show: string[] = [];
    const hide: string[] = [];
    this.view.nodes.forEach((node, i) => {
      const now = nodes[i] ?? 0;
      if ((this.shownNodes?.[i] ?? 1) !== now) (now === 1 ? show : hide).push(node.id);
    });
    const showEdges: string[] = [];
    const hideEdges: string[] = [];
    for (let e = 0; e < edges.length; e++) {
      const now = edges[e] ?? 0;
      if ((this.shownEdges?.[e] ?? 1) !== now) (now === 1 ? showEdges : hideEdges).push(this.edgeKeys[e] ?? String(e));
    }
    this.shownNodes = nodes.slice();
    this.shownEdges = edges.slice();
    this.updateCentres();
    if (show.length > 0) this.sigma.setNodesState(show, { isHidden: false });
    if (hide.length > 0) this.sigma.setNodesState(hide, { isHidden: true });
    if (showEdges.length > 0) this.sigma.setEdgesState(showEdges, { isHidden: false });
    if (hideEdges.length > 0) this.sigma.setEdgesState(hideEdges, { isHidden: true });
    if (this.hovered !== undefined && hide.includes(this.hovered)) {
      this.hovered = undefined;
      this.showNeighbourhood();
    }
  }

  /** Whether the subject `id` is drawn: in the graph and not hidden by the filters. */
  isShown(id: string): boolean {
    const graph = this.sigma.getGraph();
    if (this.killed || !graph.hasNode(id)) return false;
    return (this.shownNodes?.[graph.getNodeAttribute(id, 'index')] ?? 1) === 1;
  }

  /** Chooses the subject `id`, whose neighbourhood stays shown while nothing is hovered; undefined chooses none. */
  setSelected(id: string | undefined): void {
    if (this.killed) return;
    const graph = this.sigma.getGraph();
    const next = id !== undefined && graph.hasNode(id) ? id : undefined;
    if (next === this.selected) return;
    if (this.selected !== undefined && graph.hasNode(this.selected)) this.sigma.setNodeState(this.selected, { isHighlighted: false });
    this.selected = next;
    if (next !== undefined) this.sigma.setNodeState(next, { isHighlighted: true });
    this.showNeighbourhood();
  }

  /**
   * Marks the subject `id` as the chosen one is marked, labelled and in front, without fading
   * the others: Focus's subject in the centre. Undefined marks none. A new graph starts unmarked.
   */
  highlight(id: string | undefined): void {
    if (this.killed) return;
    const graph = this.sigma.getGraph();
    if (this.highlighted !== undefined && graph.hasNode(this.highlighted)) this.sigma.setNodeState(this.highlighted, { isHighlighted: false });
    this.highlighted = id !== undefined && graph.hasNode(id) ? id : undefined;
    if (this.highlighted !== undefined) this.sigma.setNodeState(this.highlighted, { isHighlighted: true });
  }

  /** Moves the camera to the subject `id`, zooming in if it is far out. */
  focusNode(id: string): void {
    if (this.killed || !this.sigma.getGraph().hasNode(id)) return;
    this.whenDrawn(() => {
      const data = this.sigma.getNodeDisplayData(id);
      if (!data) return;
      const camera = this.sigma.getCamera();
      void camera.animate({ x: data.x, y: data.y, ratio: Math.min(camera.ratio, FOCUS_RATIO) }, { duration: glide(FOCUS_MS) });
    });
  }

  /**
   * Runs `move`, a move of the camera, once sigma has drawn the latest positions. The camera moves
   * by sigma's display data, which are those of the last frame drawn: a move asked for with the
   * layout's final positions, as when the address names a subject, aimed where the subject was.
   */
  private whenDrawn(move: () => void): void {
    this.sigma.once('afterRender', () => {
      if (!this.killed) move();
    });
    this.sigma.scheduleRender();
  }

  /** Colours the subject `id` in `topic` at once, before the rebuild that the change of topic starts. */
  setNodeTopic(id: string, topic: PageTopic): void {
    const graph = this.sigma.getGraph();
    if (!this.killed && graph.hasNode(id)) graph.setNodeAttribute(id, 'topic', topic);
  }

  /** Whether the subject `id` is pinned. */
  isPinned(id: string): boolean {
    return this.pins.has(id);
  }

  /** Lets the subject `id` go back to where the layout puts it. */
  unpin(id: string): void {
    if (this.killed || !this.pins.delete(id)) return;
    const graph = this.sigma.getGraph();
    if (!graph.hasNode(id)) return;
    const index = graph.getNodeAttribute(id, 'index');
    graph.mergeNodeAttributes(id, { x: this.xy[2 * index] ?? 0, y: this.xy[2 * index + 1] ?? 0 });
  }

  /**
   * Fades every subject and edge outside the neighbourhood of the hovered subject, or else of the
   * chosen one; with neither, fades nothing. `force` redoes it for a graph just set.
   */
  private showNeighbourhood(force = false): void {
    if (this.killed) return;
    // Sigma has no state for edges it has not indexed: `settle` shows them once it has.
    if (this.edgesLater) return;
    const focus = this.hovered ?? this.selected;
    if (focus === this.focused && !force) return;
    this.focused = focus;
    const graph = this.sigma.getGraph();
    if (focus === undefined) {
      this.sigma.setNodesState(graph.nodes(), { isFaded: false });
      this.sigma.setEdgesState(graph.edges(), { isFaded: false, isHighlighted: false });
      return;
    }
    this.sigma.setNodesState(graph.nodes(), { isFaded: true });
    this.sigma.setNodesState([focus, ...graph.neighbors(focus)], { isFaded: false });
    this.sigma.setEdgesState(graph.edges(), { isFaded: true, isHighlighted: false });
    this.sigma.setEdgesState(graph.edges(focus), { isFaded: false, isHighlighted: true });
  }

  setTheme(theme: Theme): void {
    this.theme = theme;
    if (!this.killed) this.sigma.setStyles(stylesOf(PALETTES[theme]));
  }

  /**
   * The graph as it is drawn now, as a PNG (BRIEF.md section 11, PLAN.md task 6.5): the theme's
   * background, sigma's canvases, and the clusters' names as the page shows them. Sigma's WebGL
   * canvas keeps no drawing buffer between frames, so a frame is drawn here and copied in the same
   * task, before the browser shows it and clears the buffer.
   */
  toPng(): Promise<Blob> {
    if (this.killed || this.lost || this.held) return Promise.reject(new Error('the graph is not drawn'));
    const palette = PALETTES[this.theme];
    const scale = window.devicePixelRatio || 1;
    const { width, height } = this.sigma.getDimensions();
    const picture = document.createElement('canvas');
    picture.width = Math.max(1, Math.round(width * scale));
    picture.height = Math.max(1, Math.round(height * scale));
    const context = picture.getContext('2d');
    if (!context) return Promise.reject(new Error('this browser gave no canvas to draw on'));
    context.fillStyle = palette.background;
    context.fillRect(0, 0, picture.width, picture.height);
    // A frame of what is drawn now, with nothing indexed again.
    this.sigma.refresh({ partialGraph: { nodes: [], edges: [] }, skipIndexation: true });
    for (const canvas of this.container.querySelectorAll('canvas')) {
      if (getComputedStyle(canvas).display !== 'none') context.drawImage(canvas, 0, 0, picture.width, picture.height);
    }
    const ratio = this.sigma.getCamera().ratio;
    const names = this.clusterNames && ratio >= CLUSTER_NAMES_FROM_RATIO ? this.placedNames() : [];
    const style = this.spans[0] ? getComputedStyle(this.spans[0]) : undefined;
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.lineJoin = 'round';
    for (const name of names) {
      // Titles of pages, drawn as text on a canvas: never markup (PLAN.md section 2, invariant 11).
      context.font = `${style?.fontWeight ?? '600'} ${String(name.fontSize * scale)}px ${style?.fontFamily ?? 'sans-serif'}`;
      context.lineWidth = 4 * scale;
      context.strokeStyle = palette.background;
      context.strokeText(name.text, name.x * scale, name.y * scale);
      context.fillStyle = palette.label;
      context.fillText(name.text, name.x * scale, name.y * scale);
    }
    return new Promise((resolve, reject) => {
      picture.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('the picture could not be encoded'));
      }, 'image/png');
    });
  }

  /**
   * Moves the camera onto the subjects the filters show, as when the Map opens Explore on one
   * cluster (PLAN.md task 5.4); the whole graph when they show none.
   */
  fitShown(): void {
    if (!this.killed) this.whenDrawn(() => { this.frame(); });
  }

  /** `fitShown`, on the positions drawn. */
  private frame(): void {
    let left = Infinity;
    let right = -Infinity;
    let top = Infinity;
    let bottom = -Infinity;
    this.view.nodes.forEach((node, i) => {
      if ((this.shownNodes?.[i] ?? 1) !== 1) return;
      const data = this.sigma.getNodeDisplayData(node.id);
      if (!data) return;
      left = Math.min(left, data.x);
      right = Math.max(right, data.x);
      top = Math.min(top, data.y);
      bottom = Math.max(bottom, data.y);
    });
    if (left > right) {
      this.fit();
      return;
    }
    // Display positions are in the camera's space, where the whole graph spans 1 at ratio 1.
    const ratio = Math.min(1, Math.max(right - left, bottom - top, FIT_LEAST) * FIT_ROOM);
    void this.sigma.getCamera().animate({ x: (left + right) / 2, y: (top + bottom) / 2, ratio }, { duration: glide(FOCUS_MS) });
  }

  /** Shows the whole graph. */
  fit(): void {
    if (!this.killed) void this.sigma.getCamera().reset({ duration: glide(CAMERA_MS) });
  }

  zoomIn(): void {
    if (!this.killed) void this.sigma.getCamera().zoomIn({ factor: ZOOM_FACTOR, duration: glide(CAMERA_MS) });
  }

  zoomOut(): void {
    if (!this.killed) void this.sigma.getCamera().zoomOut({ factor: ZOOM_FACTOR, duration: glide(CAMERA_MS) });
  }

  /** Frees everything: the WebGL context, the canvases, the listeners. The renderer cannot be used again. */
  kill(): void {
    if (this.killed) return;
    this.killed = true;
    this.resizing.disconnect();
    this.sigma.kill();
    this.container.replaceChildren();
  }

  /** Writes the names of the biggest clusters at their centres while zoomed out, and none when zoomed in. */
  private placeNames(): void {
    const ratio = this.sigma.getCamera().ratio;
    const shown = this.clusterNames && ratio >= CLUSTER_NAMES_FROM_RATIO && !this.lost ? this.placedNames() : [];
    shown.forEach((name, i) => {
      let span = this.spans[i];
      if (!span) {
        span = document.createElement('span');
        span.className = 'cluster-name';
        this.names.append(span);
        this.spans.push(span);
      }
      // Cluster names come from page titles: text, never markup (PLAN.md section 2, invariant 11).
      if (span.textContent !== name.text) span.textContent = name.text;
      span.style.fontSize = `${String(name.fontSize)}px`;
      span.style.transform = `translate(${name.x.toFixed(1)}px, ${name.y.toFixed(1)}px) translate(-50%, -50%)`;
      span.hidden = false;
    });
    for (let i = shown.length; i < this.spans.length; i++) {
      const span = this.spans[i];
      if (span) span.hidden = true;
    }
  }

  private placedNames() {
    const candidates: NameCandidate[] = [];
    this.view.clusters.forEach((cluster, index) => {
      if (cluster.size < NAMED_CLUSTER_MIN_SIZE) return;
      const x = this.centres[2 * index] ?? NaN;
      const y = this.centres[2 * index + 1] ?? NaN;
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      const at = this.sigma.graphToViewport({ x, y });
      candidates.push({ index, text: cluster.name, size: cluster.size, x: at.x, y: at.y });
    });
    const { width, height } = this.sigma.getDimensions();
    return placeClusterNames(candidates, width, height);
  }
}
