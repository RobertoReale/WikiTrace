// What the renderer decides on its own, without sigma or the page (PLAN.md task 5.1): how big a
// subject and an edge are drawn, where a cluster's centre is, and which cluster names fit on the
// screen when it is zoomed out. Kept apart from renderer.ts so that it is tested in plain Node.

/** Visits beyond which a subject is drawn no bigger: a few pages read every day must not cover the map. */
export const SIZE_VISITS_CAP = 400;

/** The radius of a subject at the fitted zoom, in pixels: it grows with the square root of its visits (BRIEF.md section 10). */
export function nodeSize(visits: number): number {
  const counted = Math.min(Math.max(visits, 1), SIZE_VISITS_CAP);
  return 2 + 1.2 * Math.sqrt(counted);
}

/** The width of an edge, in pixels: heavier connections are thicker, up to a limit. */
export function edgeSize(weight: number): number {
  return Math.min(0.6 + 0.5 * Math.max(weight, 0), 2.5);
}

/**
 * The centre of each cluster: the mean position of its members. `xy` holds x then y of each node,
 * `clusterOf[i]` the cluster of node `i`. A cluster with no member has no centre (`NaN`).
 */
export function clusterCentres(xy: ArrayLike<number>, clusterOf: ArrayLike<number>, clusters: number): Float64Array {
  const sums = new Float64Array(clusters * 3);
  for (let i = 0; i < clusterOf.length; i++) {
    const c = clusterOf[i] ?? -1;
    const x = xy[2 * i] ?? NaN;
    const y = xy[2 * i + 1] ?? NaN;
    if (c < 0 || c >= clusters || !Number.isFinite(x) || !Number.isFinite(y)) continue;
    sums[3 * c] = (sums[3 * c] ?? 0) + x;
    sums[3 * c + 1] = (sums[3 * c + 1] ?? 0) + y;
    sums[3 * c + 2] = (sums[3 * c + 2] ?? 0) + 1;
  }
  const centres = new Float64Array(clusters * 2);
  for (let c = 0; c < clusters; c++) {
    const n = sums[3 * c + 2] ?? 0;
    centres[2 * c] = n > 0 ? (sums[3 * c] ?? 0) / n : NaN;
    centres[2 * c + 1] = n > 0 ? (sums[3 * c + 1] ?? 0) / n : NaN;
  }
  return centres;
}

/** Cluster names show while the camera is zoomed in less than this (sigma's ratio: 1 is the whole graph, smaller is closer). */
export const CLUSTER_NAMES_FROM_RATIO = 0.5;
/** Clusters smaller than this are not named on the graph: their subjects' own labels say enough. */
export const NAMED_CLUSTER_MIN_SIZE = 5;
/** At most this many names at once: more would hide the map they name. */
export const MAX_CLUSTER_NAMES = 40;

export interface NameCandidate {
  /** The cluster's index. */
  index: number;
  text: string;
  /** Its number of subjects: bigger clusters are named first, and in bigger type. */
  size: number;
  /** Its centre on the screen, in pixels. */
  x: number;
  y: number;
}

export interface PlacedName {
  index: number;
  text: string;
  /** Centre, in pixels. */
  x: number;
  y: number;
  fontSize: number;
  /** The box the name takes, centred on (x, y). */
  width: number;
  height: number;
}

/** Longer names are cut at a word: a cluster is named after three subjects, and three long titles would cross the map. */
export const MAX_NAME_CHARS = 32;

/** The type size of a cluster's name, in pixels: from 11 for the smallest named cluster to 15. */
export function nameFontSize(size: number): number {
  return Math.min(15, Math.max(11, 11 + 1.2 * Math.log2(Math.max(size, 1) / NAMED_CLUSTER_MIN_SIZE)));
}

/** `name`, or its beginning up to the last word that fits in `MAX_NAME_CHARS`, and an ellipsis. */
export function shortName(name: string): string {
  const text = name.trim();
  if (text.length <= MAX_NAME_CHARS) return text;
  const cut = text.slice(0, MAX_NAME_CHARS - 1);
  const space = cut.lastIndexOf(' ');
  const kept = space > MAX_NAME_CHARS / 2 ? cut.slice(0, space) : cut;
  return `${kept.replace(/[\s,;:·-]+$/u, '')}…`;
}

/**
 * An estimate of a name's box: the overlay measures nothing, so that placing forty names costs no
 * layout of the page. Proportional sans-serif type averages a little over half its size per
 * character; the halo adds a few pixels round it.
 */
function boxOf(text: string, fontSize: number): { width: number; height: number } {
  return { width: text.length * fontSize * 0.58 + 8, height: fontSize * 1.3 + 4 };
}

/**
 * Which names to show on a `width` × `height` screen, shortened: the biggest clusters first, each
 * only if its box is on the screen and overlaps no name already placed, at most `max`.
 */
export function placeClusterNames(candidates: readonly NameCandidate[], width: number, height: number, max = MAX_CLUSTER_NAMES): PlacedName[] {
  const ordered = candidates
    .filter((c) => c.size >= NAMED_CLUSTER_MIN_SIZE && c.text.trim() !== '' && Number.isFinite(c.x) && Number.isFinite(c.y))
    .sort((a, b) => b.size - a.size || a.index - b.index);
  const placed: PlacedName[] = [];
  for (const candidate of ordered) {
    if (placed.length >= max) break;
    const text = shortName(candidate.text);
    const fontSize = nameFontSize(candidate.size);
    const box = boxOf(text, fontSize);
    const left = candidate.x - box.width / 2;
    const top = candidate.y - box.height / 2;
    if (left < 0 || top < 0 || left + box.width > width || top + box.height > height) continue;
    const overlaps = placed.some(
      (other) => Math.abs(other.x - candidate.x) * 2 < other.width + box.width && Math.abs(other.y - candidate.y) * 2 < other.height + box.height,
    );
    if (overlaps) continue;
    placed.push({ index: candidate.index, text, x: candidate.x, y: candidate.y, fontSize, ...box });
  }
  return placed;
}
