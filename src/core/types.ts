// The records of the archive, one interface per IndexedDB store (BRIEF.md section 5). Pure
// types: `src/core/` imports no browser API.

/** The three default sites, and the sites the owner adds (BRIEF.md section 6). */
export type SiteId = 'wikipedia' | 'treccani' | 'ilpost' | 'custom';

/** `article` for entries and news articles; `other` for home pages, searches, talk pages and the like. */
export type PageKind = 'article' | 'other';

/** How a visit started. `newtab` is a link opened in a new tab. */
export type VisitHow = 'link' | 'newtab' | 'typed' | 'other';

/** Where a visit was learnt from. */
export type VisitSource = 'live' | 'history' | 'takeout' | 'v1' | 'manual';

/** The closed list of topics (BRIEF.md section 9). */
export type TopicId =
  | 'arts'
  | 'media'
  | 'thought'
  | 'history'
  | 'society'
  | 'economy'
  | 'science'
  | 'life'
  | 'tech'
  | 'places'
  | 'sports';

/** Store `pages`, keyed by `key` (BRIEF.md section 6). */
export interface Page {
  key: string;
  site: SiteId;
  kind: PageKind;
  /** An address that opens; `key` is for identity only. */
  url: string;
  title: string;
  lang?: string;
  /** Derived from `visits` in the same transaction, like `lastVisit` and `visitCount`. */
  firstVisit: number;
  lastVisit: number;
  visitCount: number;
  /**
   * The visit count version 1 kept for the page, which has no times: the displayed count is at
   * least this (`displayedVisits`). Not derived from `visits`.
   */
  v1Visits?: number;
}

/** Store `visits`, auto-keyed, with a unique index on `[page, time]`. */
export interface Visit {
  id?: number;
  /** The visited page's key. */
  page: string;
  /** Milliseconds since 1970: the earliest time this visit was reported at. */
  time: number;
  /**
   * The latest time this visit was reported at, when later than `time`. Reports less than 2 s
   * apart are one visit (BRIEF.md section 5); keeping their span lets a later report join the
   * visit exactly as it would have joined the reports themselves, so any order of imports gives
   * the same archive.
   */
  until?: number;
  /** The key of the page the visit came from, when known. It may name a page since removed, or a key since made an alias. */
  from?: string;
  how: VisitHow;
  source: VisitSource;
}

/** Store `aliases`, keyed by `alias`: a key that resolves to another, such as a redirect. */
export interface Alias {
  alias: string;
  key: string;
}

/**
 * How far enrichment has got with a page. `missing`: the site says the page does not exist, which
 * asking again will not change.
 */
export type FactsStatus = 'partial' | 'done' | 'failed' | 'missing';

/**
 * Where a continued fetch of a page's links stands, saved after every call so that a worker
 * stopped in the middle of a long article goes on from there. `linkHashes` keeps the last
 * complete list until the fetch ends.
 */
export interface LinksCursor {
  /** The `wiki-links` version that began it; another version starts again. */
  version: number;
  /** The answer's `continue`, sent with the next call. */
  next: Record<string, string>;
  /** Hashes of the links read so far, sorted, without repeats. */
  hashes: Float64Array;
}

/** Store `facts`, keyed by `key`: what enrichment learnt about a page (BRIEF.md section 8). */
export interface Facts {
  key: string;
  /** The Wikidata item: pages with the same one are one subject. */
  qid?: string;
  description?: string;
  /** The page's title as its site writes it: Treccani's headword, Il Post's headline. */
  title?: string;
  /** The Treccani work the entry belongs to (`opera`), such as "Enciclopedia Italiana". */
  work?: string;
  /** Wikimedia's article topics, by upstream name, with a score from 0 to 1. */
  rawTopics: Record<string, number>;
  /** Il Post's main category, Treccani's `cat1` and `cat2`. */
  categories: string[];
  tags: string[];
  /** Wikidata ids of the page's tags that are exactly a subject (BRIEF.md section 8, `concept`). */
  concepts: string[];
  /** 53-bit hashes of the normalised titles the page links to. */
  linkHashes: Float64Array;
  /** 53-bit hashes of the page's own normalised title and of the redirects into it. */
  titleHashes: Float64Array;
  /** A fetch of the page's links that has not finished yet (`wiki-links`). */
  linksCursor?: LinksCursor;
  status: FactsStatus;
  fetchedAt: number;
  version: number;
}

/** The steps of enrichment (BRIEF.md section 8). */
export type JobStep = 'wiki-meta' | 'wiki-links' | 'treccani' | 'ilpost' | 'concept' | 'topic-fallback';

/**
 * `failed` is final until the owner asks for a retry. There is no "running": a job taken by a
 * worker that the browser stopped is still `waiting`, and runs again.
 */
export type JobState = 'waiting' | 'done' | 'failed';

/** Store `jobs`, keyed by `key` and `step`: the enrichment queue (src/background/queue.ts). */
export interface Job {
  key: string;
  step: JobStep;
  state: JobState;
  /** Failed tries since the job was last queued; a 429 is the server's limit, not a try. */
  attempts: number;
  /** Not run before this time: the backoff after a failed try. */
  notBefore: number;
  /** The host the step asks, one queue lane each. */
  host: string;
  /** The page's last visit: the newest pages are looked up first. */
  lastVisit: number;
  /** The version of the step that finished it; a newer one queues it again. */
  version: number;
  /** When it last finished, done or failed. */
  doneAt?: number;
  /** Why the last try failed, in words for the dashboard. */
  error?: string;
}

/**
 * Store `overrides`, keyed by `key`: the owner's topic for a page, or name for a cluster. A record
 * with neither `topic`, `name` nor `category` says the owner took their choice away at `at`: it is
 * kept, so that a merge with an older copy does not bring the choice back (src/core/merge.ts).
 */
export interface Override {
  key: string;
  topic?: TopicId;
  name?: string;
  /**
   * The category the owner gave the page in version 1, as typed, when it names none of the
   * topics; when it does, it is `topic` instead.
   */
  category?: string;
  /**
   * When the owner last changed the record. A merge keeps the newest record (BRIEF.md section
   * 13); one without a time (version 1's, or saved before task 6.5) counts as the oldest.
   */
  at?: number;
}

/** Store `removed`, keyed by `key`: when the owner removed the page. */
export interface Removed {
  key: string;
  at: number;
}

/**
 * Store `reading`, keyed by `key`: the reading list. `key` is the page's key, or, for an address
 * no tracked site claims, the address itself (src/db/reading.ts). An entry is read once its page
 * has a visit after `savedAt` (after `unreadAt` once marked unread), or when marked read by hand.
 */
export interface ReadingEntry {
  key: string;
  title: string;
  url: string;
  /** The owner's; empty for none. */
  category: string;
  savedAt: number;
  /** When the owner marked it read by hand. */
  readAt?: number;
  /** When the owner marked it unread by hand: only a visit after it marks it read again. */
  unreadAt?: number;
}

/** Stores `derived` and `meta`, keyed by `name`. */
export interface NamedValue {
  name: string;
  value: unknown;
}

/** The owner's records, as a whole: what an import, an export or a graph build reads. */
export interface Archive {
  pages: Page[];
  visits: Visit[];
  aliases: Alias[];
  facts: Facts[];
  overrides: Override[];
  removed: Removed[];
  reading: ReadingEntry[];
}
