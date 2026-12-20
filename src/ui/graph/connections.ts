// A subject's connections as its panel lists them (BRIEF.md section 11, PLAN.md task 5.2): the
// edges the worker gives for it, turned to its side, grouped by type in the order of `EDGE_TYPES`,
// the heaviest first in each group, each with the sentence that says why it exists
// (src/core/reasons.ts). Pure: no sigma, no DOM.

import { reasonOf, type Connection, type ReasonPart } from '../../core/reasons';
import { EDGE_TYPES, type EdgeType, type GraphEdge } from '../../graph/build';

export interface ListedConnection {
  /** The subject at the other end, to move to. */
  other: string;
  weight: number;
  reason: ReasonPart[];
  /** A trail whose every visit was inferred, drawn and told as "probably". */
  inferred: boolean;
}

export interface ConnectionGroup {
  type: EdgeType;
  /** The heaviest first; equal weights in the order of the other subject's title. */
  connections: ListedConnection[];
}

/** Each group's heading in the panel. */
export const GROUP_NAMES: Readonly<Record<EdgeType, string>> = {
  trail: 'Trails',
  link: 'Links',
  about: 'Tags',
  shared: 'Shared tags',
};

/** The edge from `subject`'s side: undefined when it does not touch `subject`. */
export function connectionOf(subject: string, edge: GraphEdge, titleOf: (id: string) => string): Connection | undefined {
  const outgoing = edge.source === subject;
  if (!outgoing && edge.target !== subject) return undefined;
  const other = titleOf(outgoing ? edge.target : edge.source);
  const direction = outgoing ? 'out' : 'in';
  switch (edge.type) {
    case 'trail':
      return { type: 'trail', direction, other, times: edge.reason.times, inferred: edge.reason.inferred };
    case 'link':
      return { type: 'link', direction: edge.reason.both ? 'both' : direction, other };
    case 'about':
      return { type: 'about', direction, other, articles: edge.reason.articles };
    case 'shared':
      return { type: 'shared', other, tags: edge.reason.tags };
  }
}

/** `subject`'s edges, grouped by type and sorted by weight; types with no edge are left out. */
export function groupConnections(subject: string, edges: readonly GraphEdge[], titleOf: (id: string) => string): ConnectionGroup[] {
  const groups = new Map<EdgeType, (ListedConnection & { title: string })[]>();
  for (const edge of edges) {
    const connection = connectionOf(subject, edge, titleOf);
    if (!connection) continue;
    const other = edge.source === subject ? edge.target : edge.source;
    const list = groups.get(edge.type) ?? [];
    list.push({
      other,
      title: connection.other,
      weight: edge.weight,
      reason: reasonOf(connection),
      inferred: edge.type === 'trail' && edge.reason.times === 0,
    });
    groups.set(edge.type, list);
  }
  return EDGE_TYPES.flatMap((type) => {
    const list = groups.get(type);
    if (!list) return [];
    list.sort((a, b) => b.weight - a.weight || a.title.localeCompare(b.title, 'en') || (a.other < b.other ? -1 : a.other > b.other ? 1 : 0));
    return [{ type, connections: list.map(({ other, weight, reason, inferred }) => ({ other, weight, reason, inferred })) }];
  });
}
