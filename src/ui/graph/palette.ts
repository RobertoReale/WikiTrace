// The graph's colours in both themes (BRIEF.md sections 9 and 11, PLAN.md task 5.1): a node is
// drawn in its topic's colour, an edge in its type's. WebGL needs the colours as values, not as
// CSS variables, so they live here; tests/unit/graph-palette.test.ts checks that the background
// is the dashboard's own (`--bg0` in tokens.css) and that every topic stands out on it.
//
// Each topic keeps its hue family in both themes. Eleven hues are too many to tell apart by hue
// alone, so neighbouring hues also differ in lightness (PLAN.md task 7.1): every two topics, grey
// `unsorted` included, are at least 0.1 apart in OKLab, and each stands out from the background by
// WCAG's 3:1 for graphics; the shades were searched among Tailwind's for the largest smallest gap.
// `unsorted` is grey, as BRIEF.md section 9 asks. A colour is never the only sign of a topic: the
// legend, the panel and the Library name it. Edges are translucent: tens of thousands of them
// must not bury the subjects.

import type { PageTopic } from '../../core/topics';
import type { EdgeType } from '../../graph/build';
import type { Theme } from '../theme';

export interface GraphPalette {
  /** The page behind the graph: `--bg0` of the theme. */
  background: string;
  /** The text of subjects' labels. Clusters' names are page text, coloured by dashboard.css. */
  label: string;
  topics: Readonly<Record<PageTopic, string>>;
  edges: Readonly<Record<EdgeType, string>>;
  /**
   * Subjects and edges set back while one subject is hovered or chosen (PLAN.md task 5.2): close
   * to the background, so its neighbourhood stands out, yet still there, so the map keeps its shape.
   */
  fadedNode: string;
  fadedEdge: string;
}

export const PALETTES: Readonly<Record<Theme, GraphPalette>> = {
  light: {
    background: '#f8fafc',
    label: '#0f172a',
    topics: {
      society: '#9f1239',
      sports: '#c2410c',
      history: '#854d0e',
      places: '#3f6212',
      life: '#16a34a',
      economy: '#075985',
      tech: '#1d4ed8',
      science: '#8b5cf6',
      thought: '#6b21a8',
      arts: '#d946ef',
      media: '#ec4899',
      unsorted: '#64748b',
    },
    edges: {
      trail: 'rgba(79, 70, 229, 0.55)',
      link: 'rgba(71, 85, 105, 0.22)',
      about: 'rgba(180, 83, 9, 0.45)',
      shared: 'rgba(15, 118, 110, 0.4)',
    },
    fadedNode: '#e2e8f0',
    fadedEdge: 'rgba(148, 163, 184, 0.08)',
  },
  dark: {
    background: '#0f172a',
    label: '#e2e8f0',
    topics: {
      society: '#e11d48',
      sports: '#f97316',
      history: '#eab308',
      places: '#bef264',
      life: '#22c55e',
      economy: '#38bdf8',
      tech: '#3b82f6',
      science: '#c4b5fd',
      thought: '#9333ea',
      arts: '#d946ef',
      media: '#f472b6',
      unsorted: '#64748b',
    },
    edges: {
      trail: 'rgba(165, 180, 252, 0.55)',
      link: 'rgba(148, 163, 184, 0.2)',
      about: 'rgba(251, 191, 36, 0.4)',
      shared: 'rgba(45, 212, 191, 0.35)',
    },
    fadedNode: '#1e293b',
    fadedEdge: 'rgba(148, 163, 184, 0.06)',
  },
};
