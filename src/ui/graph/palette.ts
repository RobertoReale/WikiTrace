// The graph's colours in both themes (BRIEF.md sections 9 and 11, PLAN.md task 5.1): a node is
// drawn in its topic's colour, an edge in its type's. WebGL needs the colours as values, not as
// CSS variables, so they live here; tests/unit/graph-palette.test.ts checks that the background
// is the dashboard's own (`--bg0` in tokens.css) and that every topic stands out on it.
//
// The topics go round the colour wheel in the order of their hues, so neighbours in the legend
// are told apart by hue; the light theme takes darker shades, the dark one lighter ones, enough
// for WCAG's 3:1 for graphics either way. `unsorted` is grey, as BRIEF.md section 9 asks. Edges
// are translucent: tens of thousands of them must not bury the subjects.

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
      society: '#dc2626',
      sports: '#c2410c',
      history: '#a16207',
      places: '#4d7c0f',
      life: '#15803d',
      economy: '#0f766e',
      tech: '#0369a1',
      science: '#2563eb',
      thought: '#7c3aed',
      arts: '#c026d3',
      media: '#db2777',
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
      society: '#f87171',
      sports: '#fb923c',
      history: '#fbbf24',
      places: '#a3e635',
      life: '#4ade80',
      economy: '#2dd4bf',
      tech: '#38bdf8',
      science: '#60a5fa',
      thought: '#a78bfa',
      arts: '#e879f9',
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
