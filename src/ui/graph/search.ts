// Explore's search (BRIEF.md section 11, PLAN.md task 5.3): typed text finds subjects by name,
// whatever the accents and the capitals, so "entropia" finds Treccani's "Entropìa". A subject is
// found by its label and by the titles of its Wikipedia pages, which its keys hold, so "entropy"
// finds the subject labelled with its Italian title too.
//
// The names are folded once per graph; a search is then a scan of 10,000 short strings, well
// under a frame. Kept apart from the view so that it is tested in plain Node.

import type { GraphView } from '../../worker/protocol';

/** `text` without accents or capitals, its spaces and underscores as single spaces. */
export function foldText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[\s_]+/gu, ' ')
    .trim();
}

/** The title a Wikipedia page key holds (`wiki:it:Teoria_dell'informazione`), or none for another site's. */
function wikiTitleOf(key: string): string | undefined {
  const match = /^wiki:[^:]+:(.+)$/u.exec(key);
  return match?.[1];
}

export interface SearchIndex {
  /** For each subject, in the order of `view.nodes`: its folded names, the label first. */
  names: string[][];
}

export function searchIndexOf(view: GraphView): SearchIndex {
  return {
    names: view.nodes.map((node) => {
      const names = new Set([foldText(node.label)]);
      for (const key of node.pages) {
        const title = wikiTitleOf(key);
        if (title !== undefined) names.add(foldText(title));
      }
      return [...names];
    }),
  };
}

/** How well `name` matches `query`: 0 when it is the query, 1 when it starts with it, 2 when a word does, 3 when it holds it; -1 not at all. */
function rankOf(name: string, query: string): number {
  if (name === query) return 0;
  if (name.startsWith(query)) return 1;
  const at = name.indexOf(query);
  if (at < 0) return -1;
  return /[\s\p{P}]/u.test(name[at - 1] ?? '') ? 2 : 3;
}

/**
 * The indexes in `view.nodes` of at most `limit` subjects whose names hold `query`, among those
 * `shown` lets in (1 at a subject's index): the best matches first, then the most visited, then
 * by label. Also how many more would match among the hidden ones.
 */
export function searchSubjects(
  view: GraphView,
  index: SearchIndex,
  query: string,
  shown: Uint8Array | undefined,
  limit = 8,
): { found: number[]; hidden: number } {
  const folded = foldText(query);
  if (folded === '') return { found: [], hidden: 0 };
  const matches: { node: number; rank: number }[] = [];
  let hidden = 0;
  index.names.forEach((names, node) => {
    let best = -1;
    for (const name of names) {
      const rank = rankOf(name, folded);
      if (rank >= 0 && (best < 0 || rank < best)) best = rank;
    }
    if (best < 0) return;
    if (shown && shown[node] !== 1) hidden++;
    else matches.push({ node, rank: best });
  });
  const nodes = view.nodes;
  matches.sort((a, b) => {
    const left = nodes[a.node];
    const right = nodes[b.node];
    return a.rank - b.rank || (right?.visits ?? 0) - (left?.visits ?? 0) || (left?.label ?? '').localeCompare(right?.label ?? '') || a.node - b.node;
  });
  return { found: matches.slice(0, limit).map((match) => match.node), hidden };
}
