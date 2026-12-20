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

import Graph from 'graphology';
import Sigma, { DEFAULT_STYLES } from 'sigma';
import type { PageTopic } from '../../core/topics';
import { EDGE_TYPES, type EdgeType } from '../../graph/build';
import type { GraphView } from '../../worker/protocol';
import type { Theme } from '../theme';
import { CLUSTER_NAMES_FROM_RATIO, clusterCentres, edgeSize, NAMED_CLUSTER_MIN_SIZE, nodeSize, placeClusterNames, type NameCandidate } from './drawing';
import { PALETTES, type GraphPalette } from './palette';
import { canDraw, WebGLUnavailable } from './webgl';

/** A subject is labelled once it is drawn at least this wide, in pixels: the most visited at once, the rest as you zoom in. */
export const LABEL_FROM_PX = 9;
/** How far the camera may zoom in and out, as sigma's ratio: 1 shows the whole graph. */
const MIN_RATIO = 0.02;
const MAX_RATIO = 3;
/** One click on Zoom in or Zoom out. */
const ZOOM_FACTOR = 1.6;
const CAMERA_MS = 250;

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

export interface RendererEvents {
  /** The camera moved: `zoom` is 1 for the whole graph, 2 for twice as close. */
  onZoom?(zoom: number): void;
  /** The browser took the WebGL context away; the picture is gone until it is restored. */
  onContextLost?(): void;
  /** The context is back and the picture with it. */
  onContextRestored?(): void;
}

function stylesOf(palette: GraphPalette) {
  return {
    nodes: [
      DEFAULT_STYLES.nodes,
      {
        color: { attribute: 'topic', dict: palette.topics, defaultValue: palette.topics.unsorted },
        labelColor: palette.label,
        // Behind a hovered subject's label: the default is white, which hides light text.
        backdropColor: palette.background,
      },
    ],
    edges: [DEFAULT_STYLES.edges, { color: { attribute: 'kind', dict: palette.edges, defaultValue: palette.edges.link } }],
  };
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
} as const;

function graphOf(view: GraphView, xy: Float32Array): SubjectGraph {
  const graph: SubjectGraph = new Graph({ type: 'mixed', multi: true, allowSelfLoops: true });
  view.nodes.forEach((node, index) => {
    graph.addNode(node.id, {
      x: xy[2 * index] ?? 0,
      y: xy[2 * index + 1] ?? 0,
      size: nodeSize(node.visits),
      label: node.label,
      topic: node.topic,
      index,
    });
  });
  const { source, target, type, weight } = view.edges;
  for (let e = 0; e < source.length; e++) {
    const from = view.nodes[source[e] ?? -1]?.id;
    const to = view.nodes[target[e] ?? -1]?.id;
    const kind = EDGE_TYPES[type[e] ?? -1];
    if (from === undefined || to === undefined || kind === undefined) continue;
    const attributes: EdgeAttributes = { size: edgeSize(weight[e] ?? 0), kind };
    // `shared` is the only edge with no direction; the others are drawn alike, without arrows.
    if (kind === 'shared') graph.addUndirectedEdgeWithKey(String(e), from, to, attributes);
    else graph.addDirectedEdgeWithKey(String(e), from, to, attributes);
  }
  return graph;
}

export class GraphRenderer {
  private readonly sigma: Sigma<NodeAttributes, EdgeAttributes>;
  private readonly names: HTMLElement;
  private readonly spans: HTMLSpanElement[] = [];
  private readonly resizing: ResizeObserver;
  private view: GraphView;
  private clusterOf: Uint32Array;
  /** x then y of each cluster's centre, in graph coordinates. */
  private centres: Float64Array;
  private lost = false;
  private killed = false;

  /**
   * Draws `view` at the positions `xy` (x then y of each node, in the order of `view.nodes`) inside
   * `container`, which must have a size. Throws `WebGLUnavailable` when there is nothing to draw with.
   */
  static create(container: HTMLElement, view: GraphView, xy: Float32Array, theme: Theme, events: RendererEvents = {}): GraphRenderer {
    if (!canDraw()) throw new WebGLUnavailable('This browser has WebGL turned off.');
    return new GraphRenderer(container, view, xy, theme, events);
  }

  private constructor(
    private readonly container: HTMLElement,
    view: GraphView,
    xy: Float32Array,
    theme: Theme,
    private readonly events: RendererEvents,
  ) {
    this.view = view;
    this.clusterOf = Uint32Array.from(view.nodes, (node) => node.cluster);
    this.centres = clusterCentres(xy, this.clusterOf, view.clusters.length);
    try {
      this.sigma = new Sigma(graphOf(view, xy), container, { styles: stylesOf(PALETTES[theme]), settings: SETTINGS });
    } catch (error) {
      // Sigma may have left half its layers behind.
      container.replaceChildren();
      throw new WebGLUnavailable(error instanceof Error ? error.message : String(error));
    }
    this.names = this.sigma.createLayer('cluster-names', 'div', { style: { inset: '0', pointerEvents: 'none', overflow: 'hidden' } });
    this.names.setAttribute('aria-hidden', 'true');
    this.sigma.on('afterRender', () => {
      this.placeNames();
    });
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

  /** Moves every node to `xy`, in the order of the graph's nodes, without rebuilding anything. */
  setPositions(xy: Float32Array): void {
    if (this.killed || xy.length !== this.view.nodes.length * 2) return;
    this.sigma.getGraph().updateEachNodeAttributes(
      (_key, attributes) => {
        attributes.x = xy[2 * attributes.index] ?? attributes.x;
        attributes.y = xy[2 * attributes.index + 1] ?? attributes.y;
        return attributes;
      },
      { attributes: ['x', 'y'] },
    );
    this.centres = clusterCentres(xy, this.clusterOf, this.view.clusters.length);
  }

  /** Draws another graph in place of this one, at the positions `xy`, and shows all of it. */
  setGraph(view: GraphView, xy: Float32Array): void {
    if (this.killed) return;
    this.view = view;
    this.clusterOf = Uint32Array.from(view.nodes, (node) => node.cluster);
    this.centres = clusterCentres(xy, this.clusterOf, view.clusters.length);
    this.sigma.setGraph(graphOf(view, xy));
    this.sigma.getCamera().setState({ x: 0.5, y: 0.5, ratio: 1, angle: 0 });
  }

  setTheme(theme: Theme): void {
    if (!this.killed) this.sigma.setStyles(stylesOf(PALETTES[theme]));
  }

  /** Shows the whole graph. */
  fit(): void {
    if (!this.killed) void this.sigma.getCamera().reset({ duration: CAMERA_MS });
  }

  zoomIn(): void {
    if (!this.killed) void this.sigma.getCamera().zoomIn({ factor: ZOOM_FACTOR, duration: CAMERA_MS });
  }

  zoomOut(): void {
    if (!this.killed) void this.sigma.getCamera().zoomOut({ factor: ZOOM_FACTOR, duration: CAMERA_MS });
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
    const shown = ratio >= CLUSTER_NAMES_FROM_RATIO && !this.lost ? this.placedNames() : [];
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
