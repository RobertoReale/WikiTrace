// Google Takeout's Chrome history (BRIEF.md section 7.3), read as a stream so that a file of
// hundreds of megabytes never sits in memory: bytes go through a streaming `TextDecoder` into an
// incremental JSON reader written for this one shape, and only the few fields of each entry are
// kept. Runs in the Takeout worker (`takeout-worker.ts`) and in plain Node; imports no browser API.
//
// The shape is not verified on a recent export, so the reader is tolerant:
// - a history list is any array at the top of the file, or under a key of the top-level object,
//   with at least one entry that has a `url` and a `time_usec`; `Browser History` is one even when
//   empty. Other arrays are listed as ignored, other values skipped without being kept;
// - an entry of a history list without them (not an object, no address, no valid time) is counted
//   as broken, and the reading goes on; keys it does not know are counted by name and ignored;
// - a file that breaks off, or stops being JSON, after some entries were read gives those entries,
//   and says where and why it stopped; one that gives none is refused with a message saying what
//   to choose instead.

import { identifyPage } from '../core/keys';
import { pageTitle, siteSwitch } from '../core/navigation';
import type { CustomSite } from '../core/sites';

/** An entry of a history list with an address and a time. */
export interface TakeoutEntry {
  url: string;
  /** Milliseconds since 1970, from `time_usec`. */
  time: number;
  title?: string;
  /** `page_transition` as the file writes it, else `page_transition_qualifier`. */
  transition?: string;
}

/** What the reader made of a file. */
export interface TakeoutRead {
  /** Entries in the history lists. */
  entries: number;
  /** Entries with an address and a time. */
  read: number;
  /** Entries of the history lists without them: not an object, no `url`, no valid `time_usec`. */
  broken: number;
  /** The history lists: `''` for an array at the top of the file, else its key. */
  lists: string[];
  /** Arrays with no entry carrying an address and a time, and how many entries each had. */
  ignored: { name: string; entries: number }[];
  /** The field names of the history lists' entries, and how many entries have each, most first. */
  fields: { name: string; count: number }[];
  /** The top-level keys, when the file is an object (the first 100). */
  keys: string[];
  /** False when the reading stopped before the end of the file; `problem` says why. */
  complete: boolean;
  problem?: string;
}

/** A file the reader refuses: the message says what is wrong and what to choose instead. */
export class TakeoutError extends Error {
  override name = 'TakeoutError';
}

const CHOOSE = 'Choose History.json (or BrowserHistory.json) in the Takeout/Chrome folder of the unzipped export.';

/** The message for a file with nothing to read. */
const NOT_TAKEOUT = `This file is not Chrome's history from Google Takeout: it has no list of entries with "url" and "time_usec". ${CHOOSE}`;

/** A string longer than this (in UTF-16 units) is not kept: no address or title is that long. */
export const MAX_STRING = 1 << 20;
const MAX_KEYS = 100;
const HISTORY_LIST = 'Browser History';

/** Stands for a string too long to keep. */
const TOO_LONG = Symbol('too long');
type Primitive = string | number | boolean | null | typeof TOO_LONG;

// Where the tokenizer is. Numbers, not an enum: the loop below compares them on every character.
const VALUE = 0; // a value is expected
const VALUE_OR_END = 1; // after `[`
const KEY = 2; // after `,` in an object
const KEY_OR_END = 3; // after `{`
const COLON = 4;
const AFTER = 5; // after a value: `,` or the container's end
const STRING = 6;
const ESCAPE = 7;
const UNICODE = 8;
const NUMBER = 9;
const LITERAL = 10;
const DONE = 11; // the top-level value is complete
const FAILED = 12;

const OBJECT = 0;
const ARRAY = 1;

const ESCAPES: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };

function isSpace(code: number): boolean {
  return code === 0x20 || code === 0x0a || code === 0x0d || code === 0x09;
}

function isNumberChar(code: number): boolean {
  return (code >= 0x30 && code <= 0x39) || code === 0x2d || code === 0x2b || code === 0x2e || code === 0x65 || code === 0x45;
}

function isLetter(code: number): boolean {
  return code >= 0x61 && code <= 0x7a;
}

interface List {
  name: string;
  entries: number;
  read: number;
  broken: number;
  fields: Map<string, number>;
}

/** The fields kept of the entry being read. */
interface Entry {
  url?: Primitive;
  time?: Primitive;
  title?: Primitive;
  transition?: Primitive;
  qualifier?: Primitive;
  names: Set<string>;
}

/**
 * A copy of `text` that does not share the decoded chunk it was cut from. Engines make a slice a
 * view of its parent string, so keeping a slice would keep its whole chunk: measured on a 200 MB
 * file, the kept addresses and titles held about 400 MB of chunks this way.
 */
function own(text: string): string {
  return (` ${text}`).slice(1);
}

/** `time_usec` as a time in milliseconds, or undefined. Exports may write it as a number or a string. */
function timeOf(value: Primitive | undefined): number | undefined {
  let usec: number;
  if (typeof value === 'number') usec = value;
  else if (typeof value === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(value)) usec = Number(value);
  else return undefined;
  return Number.isFinite(usec) && usec >= 0 ? usec / 1000 : undefined;
}

/**
 * Reads a Takeout history file fed in chunks of bytes, calling `onEntry` for each entry with an
 * address and a time, in the file's order. `write` returns false once nothing more can be read;
 * `end` says what was read, or throws a `TakeoutError` when the file has nothing to read.
 */
export class TakeoutParser {
  private readonly decoder = new TextDecoder('utf-8');
  private readonly onEntry: (entry: TakeoutEntry) => void;
  private bytes = 0;
  private offset = 0;
  private state = VALUE;
  private readonly stack: number[] = [];
  // The string, number or literal being read.
  private isKey = false;
  private capture = false;
  private pieces: string[] = [];
  private length = 0;
  private hex = 0;
  private hexDigits = 0;
  private token = '';
  // The shape around the value being read.
  private topKind = -1;
  private key = '';
  private listLevel = 0;
  private entryLevel = 0;
  private list: List | undefined;
  private entry: Entry | undefined;
  private field = '';
  private readonly lists: List[] = [];
  private readonly keys: string[] = [];
  private problem: string | undefined;

  constructor(onEntry: (entry: TakeoutEntry) => void) {
    this.onEntry = onEntry;
  }

  /** Reads the next bytes. False when the reading has stopped and further bytes would be ignored. */
  write(chunk: Uint8Array): boolean {
    if (this.state === FAILED) return false;
    if (this.bytes === 0 && chunk.length >= 2) {
      const [a, b] = chunk;
      if ((a === 0x50 && b === 0x4b) || (a === 0x1f && b === 0x8b)) {
        throw new TakeoutError(`This is a compressed archive, not the history itself. Extract it first. ${CHOOSE}`);
      }
    }
    this.bytes += chunk.length;
    this.feed(this.decoder.decode(chunk, { stream: true }));
    return this.settle();
  }

  /** Ends the reading: what was read, or a `TakeoutError` when the file gives nothing to import. */
  end(): TakeoutRead {
    if (this.state !== FAILED) {
      this.feed(this.decoder.decode());
      if (this.state === NUMBER || this.state === LITERAL) this.feed(' ');
      if (this.bytes === 0) throw new TakeoutError(`The file is empty. ${CHOOSE}`);
      if (this.state !== DONE && this.state !== FAILED) this.fail('the file ends in the middle of its data');
      this.settle();
    }
    const history = this.lists.filter((list) => list.read > 0 || list.name === HISTORY_LIST);
    if (history.length === 0) {
      if (this.problem !== undefined && this.topKind === -1) {
        throw new TakeoutError(`This file is not JSON (${this.problem}), so it is not Chrome's history from Google Takeout. ${CHOOSE}`);
      }
      throw new TakeoutError(NOT_TAKEOUT);
    }
    const fields = new Map<string, number>();
    for (const list of history) {
      for (const [name, count] of list.fields) fields.set(name, (fields.get(name) ?? 0) + count);
    }
    const read: TakeoutRead = {
      entries: history.reduce((sum, list) => sum + list.entries, 0),
      read: history.reduce((sum, list) => sum + list.read, 0),
      broken: history.reduce((sum, list) => sum + list.broken, 0),
      lists: history.map((list) => list.name),
      ignored: this.lists.filter((list) => !history.includes(list)).map((list) => ({ name: list.name, entries: list.entries })),
      fields: [...fields].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1)),
      keys: [...this.keys],
      complete: this.problem === undefined,
    };
    if (this.problem !== undefined) read.problem = this.problem;
    return read;
  }

  /** After a failure: stops at once when nothing was read, which cannot get better. */
  private settle(): boolean {
    if (this.state !== FAILED) return true;
    const anything = this.lists.some((list) => list.read > 0 || list.name === HISTORY_LIST);
    if (!anything) this.end();
    return false;
  }

  private fail(reason: string): void {
    this.problem ??= reason;
    this.state = FAILED;
  }

  private failAt(text: string, i: number): void {
    const char = text.charAt(i);
    this.fail(`unexpected ${JSON.stringify(char)} at character ${String(this.offset + i + 1)}`);
  }

  private feed(text: string): void {
    const n = text.length;
    let i = 0;
    while (i < n) {
      const state = this.state;
      if (state === STRING) {
        // The fast path: copy up to the next quote or backslash in one slice.
        let j = i;
        let code = text.charCodeAt(j);
        while (j < n && code !== 0x22 && code !== 0x5c) code = text.charCodeAt(++j);
        if (j > i) this.append(text.slice(i, j));
        if (j === n) break;
        i = j + 1;
        if (code === 0x22) this.endString();
        else this.state = ESCAPE;
        continue;
      }
      const code = text.charCodeAt(i);
      switch (state) {
        case VALUE:
        case VALUE_OR_END:
          if (isSpace(code)) break;
          if (state === VALUE_OR_END && code === 0x5d) {
            this.close(ARRAY);
            break;
          }
          if (!this.startValue(code)) {
            this.failAt(text, i);
            return;
          }
          if (this.state === NUMBER || this.state === LITERAL) this.token = text.charAt(i);
          break;
        case KEY:
        case KEY_OR_END:
          if (isSpace(code)) break;
          if (code === 0x22) {
            this.startString(true);
            break;
          }
          if (state === KEY_OR_END && code === 0x7d) {
            this.close(OBJECT);
            break;
          }
          this.failAt(text, i);
          return;
        case COLON:
          if (isSpace(code)) break;
          if (code !== 0x3a) {
            this.failAt(text, i);
            return;
          }
          this.state = VALUE;
          break;
        case AFTER: {
          if (isSpace(code)) break;
          const top = this.stack.at(-1);
          if (code === 0x2c) this.state = top === OBJECT ? KEY : VALUE;
          else if (code === 0x7d && top === OBJECT) this.close(OBJECT);
          else if (code === 0x5d && top === ARRAY) this.close(ARRAY);
          else {
            this.failAt(text, i);
            return;
          }
          break;
        }
        case ESCAPE: {
          if (code === 0x75) {
            this.hex = 0;
            this.hexDigits = 0;
            this.state = UNICODE;
            break;
          }
          const escaped = ESCAPES[text.charAt(i)];
          if (escaped === undefined) {
            this.failAt(text, i);
            return;
          }
          this.append(escaped);
          this.state = STRING;
          break;
        }
        case UNICODE: {
          const digit = Number.parseInt(text.charAt(i), 16);
          if (Number.isNaN(digit)) {
            this.failAt(text, i);
            return;
          }
          this.hex = this.hex * 16 + digit;
          if (++this.hexDigits === 4) {
            // Surrogate pairs come as two escapes, whose halves join in the string.
            this.append(String.fromCharCode(this.hex));
            this.state = STRING;
          }
          break;
        }
        case NUMBER:
          if (isNumberChar(code)) {
            this.token += text.charAt(i);
            break;
          }
          if (!this.endNumber()) {
            this.failAt(text, i - 1);
            return;
          }
          continue; // the character ends the number and is read again
        case LITERAL:
          if (isLetter(code)) {
            this.token += text.charAt(i);
            break;
          }
          if (!this.endLiteral()) {
            this.failAt(text, i - 1);
            return;
          }
          continue;
        case DONE:
          if (isSpace(code)) break;
          this.failAt(text, i);
          return;
        default:
          return;
      }
      i++;
    }
    this.offset += n;
  }

  private startValue(code: number): boolean {
    if (code === 0x22) this.startString(false);
    else if (code === 0x7b) this.open(OBJECT);
    else if (code === 0x5b) this.open(ARRAY);
    else if ((code >= 0x30 && code <= 0x39) || code === 0x2d) this.state = NUMBER;
    else if (code === 0x74 || code === 0x66 || code === 0x6e) this.state = LITERAL;
    else return false;
    return true;
  }

  private startString(isKey: boolean): void {
    this.isKey = isKey;
    const level = this.stack.length;
    // Kept: the top-level object's keys, and an entry's own keys and values.
    this.capture = (isKey && level === 1 && this.topKind === OBJECT) || (this.entry !== undefined && level === this.entryLevel);
    this.pieces = [];
    this.length = 0;
    this.state = STRING;
  }

  private append(piece: string): void {
    if (!this.capture) return;
    this.length += piece.length;
    if (this.length <= MAX_STRING) this.pieces.push(piece);
    else this.pieces = [];
  }

  private endString(): void {
    const value: Primitive = !this.capture ? '' : this.length > MAX_STRING ? TOO_LONG : this.pieces.join('');
    this.pieces = [];
    if (this.isKey) {
      this.onKey(typeof value === 'string' ? value : '');
      this.state = COLON;
    } else {
      this.onValue(value);
    }
  }

  private endNumber(): boolean {
    // Lenient where `Number` is (`01`, `+1`, `1.`), which loses nothing; a time must be finite anyway.
    const value = Number(this.token);
    if (Number.isNaN(value)) return false;
    this.onValue(value);
    return true;
  }

  private endLiteral(): boolean {
    const literal = this.token;
    if (literal === 'true') this.onValue(true);
    else if (literal === 'false') this.onValue(false);
    else if (literal === 'null') this.onValue(null);
    else return false;
    return true;
  }

  private afterValue(): void {
    this.state = this.stack.length === 0 ? DONE : AFTER;
  }

  // The shape: which list and which entry each token belongs to.

  private open(kind: number): void {
    const level = this.stack.length; // the level of the value being opened, before it opens
    if (level === 0) {
      this.topKind = kind;
      if (kind === ARRAY) this.startList('', 1);
    } else if (level === 1 && this.topKind === OBJECT && kind === ARRAY) {
      this.startList(this.key, 2);
    } else if (this.list !== undefined && level === this.listLevel) {
      this.list.entries++;
      if (kind === OBJECT) {
        this.entry = { names: new Set() };
        this.entryLevel = level + 1;
      } else {
        this.list.broken++;
      }
    } else if (this.entry !== undefined && level === this.entryLevel) {
      this.entry.names.add(this.field);
    }
    this.stack.push(kind);
    this.state = kind === OBJECT ? KEY_OR_END : VALUE_OR_END;
  }

  private close(kind: number): void {
    const level = this.stack.length;
    this.stack.pop();
    if (kind === OBJECT && this.entry !== undefined && level === this.entryLevel) this.endEntry(this.entry);
    else if (kind === ARRAY && this.list !== undefined && level === this.listLevel) this.list = undefined;
    this.afterValue();
  }

  private onKey(name: string): void {
    const level = this.stack.length;
    if (level === 1 && this.topKind === OBJECT) {
      this.key = name;
      if (this.keys.length < MAX_KEYS) this.keys.push(own(name));
    } else if (this.entry !== undefined && level === this.entryLevel) {
      this.field = name;
    }
  }

  private onValue(value: Primitive): void {
    const level = this.stack.length;
    if (this.list !== undefined && level === this.listLevel) {
      // An entry that is not an object.
      this.list.entries++;
      this.list.broken++;
    } else if (this.entry !== undefined && level === this.entryLevel) {
      const entry = this.entry;
      entry.names.add(this.field);
      if (this.field === 'url') entry.url = value;
      else if (this.field === 'time_usec') entry.time = value;
      else if (this.field === 'title') entry.title = value;
      else if (this.field === 'page_transition') entry.transition = value;
      else if (this.field === 'page_transition_qualifier') entry.qualifier = value;
    }
    this.afterValue();
  }

  private startList(name: string, level: number): void {
    const list: List = { name, entries: 0, read: 0, broken: 0, fields: new Map() };
    this.lists.push(list);
    this.list = list;
    // Entries are the values opened at this level, inside the list.
    this.listLevel = level;
  }

  private endEntry(entry: Entry): void {
    this.entry = undefined;
    const list = this.list;
    if (list === undefined) return;
    for (const name of entry.names) {
      const count = list.fields.get(name);
      if (count === undefined) list.fields.set(own(name), 1);
      else list.fields.set(name, count + 1);
    }
    const time = timeOf(entry.time);
    if (typeof entry.url !== 'string' || entry.url === '' || time === undefined) {
      list.broken++;
      return;
    }
    list.read++;
    const read: TakeoutEntry = { url: own(entry.url), time };
    if (typeof entry.title === 'string') read.title = own(entry.title);
    // A third-party guide reads the transition from `page_transition_qualifier` (docs/decisions.md, 2.5).
    const transition = typeof entry.transition === 'string' ? entry.transition : entry.qualifier;
    if (typeof transition === 'string') read.transition = own(transition);
    this.onEntry(read);
  }
}

/** An entry on a tracked site, as the worker sends it to the page. */
export interface TakeoutVisit extends TakeoutEntry {
  key: string;
  /** As `siteSwitch` names it. */
  site: string;
}

export interface TakeoutFile {
  /** The entries of the tracked sites, in the file's order. */
  visits: TakeoutVisit[];
  /** Entries with an address and a time on no tracked site. */
  other: number;
  read: TakeoutRead;
}

export interface ReadOptions {
  custom?: readonly CustomSite[];
  /** Called after each chunk with the bytes read so far. */
  onProgress?(bytes: number): void;
}

/** Reads a Takeout file from a stream and keeps the entries of the tracked sites. */
export async function readTakeoutFile(stream: ReadableStream<Uint8Array>, options: ReadOptions = {}): Promise<TakeoutFile> {
  const custom = options.custom ?? [];
  const visits: TakeoutVisit[] = [];
  let other = 0;
  const parser = new TakeoutParser((entry) => {
    const identity = identifyPage(entry.url, custom);
    if (identity === null) {
      other++;
      return;
    }
    const visit: TakeoutVisit = { url: entry.url, time: entry.time, key: identity.key, site: siteSwitch(identity, entry.url, custom) };
    const title = pageTitle(entry.title, identity, entry.url);
    if (title !== undefined) visit.title = title;
    if (entry.transition !== undefined) visit.transition = entry.transition;
    visits.push(visit);
  });
  const reader = stream.getReader();
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      const more = parser.write(value);
      options.onProgress?.(bytes);
      if (!more) break;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return { visits, other, read: parser.end() };
}
