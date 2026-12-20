// Why a connection exists, in a sentence (BRIEF.md sections 10 and 11, PLAN.md section 2,
// invariant 5): the panel of a subject says it for each of its connections, from that subject's
// side, which the sentences call "it". Pure, no browser API.
//
// A sentence is a list of parts: plain text, and names (titles and tags) that the interface sets
// apart. Names are written by strangers, so they stay data until the interface puts them in the
// page as text (invariant 11); nothing here builds markup.
//
// An inferred trail is told as "probably": the visit came from a link whose page the archive does
// not know, and the most recent page visited before it that links to it is only the likeliest one
// (BRIEF.md section 10). The other types have no inferred form: a link, a tag or a shared tag is
// read from the pages themselves.

/** A name in a sentence: the title of the subject at the other end, or a tag. */
export interface NamePart {
  name: string;
}

export type ReasonPart = string | NamePart;

/** "You went from one to the other": visits recorded with their origin, and inferred ones. */
export interface TrailConnection {
  type: 'trail';
  /** `in`: from the other subject to this one; `out`: from this one to the other. */
  direction: 'in' | 'out';
  /** The other subject's title. */
  other: string;
  /** Visits whose origin was recorded. */
  times: number;
  /** Visits whose origin was inferred. */
  inferred: number;
}

/** "One article links to the other". */
export interface LinkConnection {
  type: 'link';
  /** `in`: the other links to this one; `out`: this one links to the other; `both`: each to the other. */
  direction: 'in' | 'out' | 'both';
  other: string;
}

/** "An Il Post article has a tag that is the other subject". */
export interface AboutConnection {
  type: 'about';
  /** `in`: the other is an article tagged with this subject; `out`: this is an article tagged with the other. */
  direction: 'in' | 'out';
  other: string;
  /** Articles with that tag, these included. */
  articles: number;
}

/** "The two share uncommon tags". */
export interface SharedConnection {
  type: 'shared';
  other: string;
  /** The tags, as normalised, in the order to list them. */
  tags: readonly string[];
}

export type Connection = TrailConnection | LinkConnection | AboutConnection | SharedConnection;

function name(text: string): NamePart {
  return { name: text };
}

/** "once", "twice", "3 times". */
export function times(n: number): string {
  if (n === 1) return 'once';
  if (n === 2) return 'twice';
  return `${n.toLocaleString('en')} times`;
}

/** Names joined as English lists them: "a", "a and b", "a, b and c". */
function listOf(names: readonly string[]): ReasonPart[] {
  const parts: ReasonPart[] = [];
  names.forEach((text, i) => {
    if (i > 0) parts.push(i === names.length - 1 ? ' and ' : ', ');
    parts.push(name(text));
  });
  return parts;
}

function trailReason({ direction, other, times: recorded, inferred }: TrailConnection): ReasonPart[] {
  // "You opened it from X", "You opened X from it".
  const opened: ReasonPart[] = direction === 'in' ? ['opened it from ', name(other)] : ['opened ', name(other), ' from it'];
  if (recorded > 0 && inferred > 0) return ['You ', ...opened, ` ${times(recorded)}, and probably ${inferred.toLocaleString('en')} more ${inferred === 1 ? 'time' : 'times'}`];
  if (recorded > 0) return ['You ', ...opened, ` ${times(recorded)}`];
  return ['You probably ', ...opened, ` ${times(inferred)}`];
}

function linkReason({ direction, other }: LinkConnection): ReasonPart[] {
  if (direction === 'both') return [name(other), ' and it link to each other'];
  if (direction === 'in') return [name(other), ' links to it'];
  return ['It links to ', name(other)];
}

function aboutReason({ direction, other, articles }: AboutConnection): ReasonPart[] {
  const others = articles - 1;
  if (direction === 'out') {
    // This is the article: "Tagged X".
    if (others <= 0) return ['Tagged ', name(other)];
    return ['Tagged ', name(other), `, like ${others.toLocaleString('en')} other ${others === 1 ? 'article' : 'articles'}`];
  }
  if (others <= 0) return [name(other), ' is tagged with it'];
  return [name(other), ` is tagged with it, one of ${articles.toLocaleString('en')} articles with that tag`];
}

function sharedReason({ other, tags }: SharedConnection): ReasonPart[] {
  return ['Shares ', tags.length === 1 ? 'the tag ' : 'the tags ', ...listOf(tags), ' with ', name(other)];
}

/** The sentence that says why `connection` exists, from the side of the subject it is listed under. */
export function reasonOf(connection: Connection): ReasonPart[] {
  switch (connection.type) {
    case 'trail':
      return trailReason(connection);
    case 'link':
      return linkReason(connection);
    case 'about':
      return aboutReason(connection);
    case 'shared':
      return sharedReason(connection);
  }
}

/** The sentence as plain text, for a label or a test. */
export function reasonText(parts: readonly ReasonPart[]): string {
  return parts.map((part) => (typeof part === 'string' ? part : part.name)).join('');
}
