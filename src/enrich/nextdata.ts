// What a Next.js page says about itself, read from its HTML as text: the service worker has no
// DOM parser. Treccani and Il Post (BRIEF.md section 3) embed their data as JSON in
// `<script id="__NEXT_DATA__">`, which `treccani.ts` and `ilpost.ts` read. Nothing here inserts
// text into a document (PLAN.md section 2, invariant 11): it is only ever compared and stored.
//
// The HTML is scanned as tags, not searched with one regular expression, so that text that looks
// like markup does not fool it: a decoy in a comment, inside another script, or written as
// `&lt;script&gt;` in the page's text is not the page's data.

/** A start tag, and the text of an element whose content is raw text (`<script>`, `<title>`…). */
export interface HtmlTag {
  /** Lower case. */
  name: string;
  /** Lower-case names to values with their character references decoded. */
  attributes: ReadonlyMap<string, string>;
  /** The content of a raw-text element, as written; undefined for any other element. */
  text?: string;
}

// Elements whose content is text up to their end tag, never tags (the HTML standard's raw text
// and escapable raw text elements, plus `noscript`, which a browser with scripts reads so).
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript', 'plaintext']);

const ATTRIBUTE = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/gu;

/** Where the tag that starts at `from` (just after its name) ends, past its `>`, minding quotes. */
function tagEnd(html: string, from: number): number {
  let quote: string | undefined;
  for (let i = from; i < html.length; i++) {
    const char = html[i];
    if (quote !== undefined) {
      if (char === quote) quote = undefined;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '>') {
      return i + 1;
    }
  }
  return html.length;
}

function attributesOf(source: string): Map<string, string> {
  const attributes = new Map<string, string>();
  for (const match of source.matchAll(ATTRIBUTE)) {
    const name = (match[1] ?? '').toLowerCase();
    // The first of repeated attributes wins, as in a browser.
    if (name === '' || attributes.has(name)) continue;
    attributes.set(name, decodeEntities(match[2] ?? match[3] ?? match[4] ?? ''));
  }
  return attributes;
}

/** Every start tag of `html`, in order, skipping comments, doctypes and end tags. */
export function* scanTags(html: string): Generator<HtmlTag> {
  let i = 0;
  while (i < html.length) {
    const open = html.indexOf('<', i);
    if (open < 0) return;
    if (html.startsWith('<!--', open)) {
      const close = html.indexOf('-->', open + 4);
      i = close < 0 ? html.length : close + 3;
      continue;
    }
    const name = /^<([a-zA-Z][^\s/>]*)/u.exec(html.slice(open, open + 64))?.[1];
    if (name === undefined) {
      // An end tag, a doctype, a processing instruction, or a `<` that opens nothing.
      i = /^<[/!?]/u.test(html.slice(open, open + 2)) ? tagEnd(html, open + 2) : open + 1;
      continue;
    }
    const end = tagEnd(html, open + 1 + name.length);
    const lower = name.toLowerCase();
    const attributes = attributesOf(html.slice(open + 1 + name.length, html[end - 1] === '>' ? end - 1 : end));
    if (!RAW_TEXT.has(lower)) {
      yield { name: lower, attributes };
      i = end;
      continue;
    }
    // Raw text runs to the first end tag of the same name, whatever it contains.
    const closing = new RegExp(`</${lower}(?=[\\s/>]|$)`, 'iu');
    const rest = html.slice(end);
    const at = closing.exec(rest)?.index ?? rest.length;
    yield { name: lower, attributes, text: rest.slice(0, at) };
    i = end + at;
  }
}

/** A character given by its code point, for those that would be invisible in the source. */
function char(code: number): string {
  return String.fromCodePoint(code);
}

// Named character references a page's titles are likely to use; any other stays as written.
const NAMED: Readonly<Record<string, string>> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: char(0xa0),
  agrave: 'à', aacute: 'á', egrave: 'è', eacute: 'é', igrave: 'ì', iacute: 'í', ograve: 'ò', oacute: 'ó', ugrave: 'ù', uacute: 'ú',
  Agrave: 'À', Aacute: 'Á', Egrave: 'È', Eacute: 'É', Igrave: 'Ì', Iacute: 'Í', Ograve: 'Ò', Oacute: 'Ó', Ugrave: 'Ù', Uacute: 'Ú',
  acirc: 'â', ecirc: 'ê', icirc: 'î', ocirc: 'ô', ucirc: 'û', auml: 'ä', euml: 'ë', iuml: 'ï', ouml: 'ö', uuml: 'ü',
  Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', ccedil: 'ç', Ccedil: 'Ç', ntilde: 'ñ', Ntilde: 'Ñ', szlig: 'ß',
  laquo: '«', raquo: '»', lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„',
  ndash: '–', mdash: '—', hellip: '…', middot: '·', bull: '•', deg: '°', copy: '©', reg: '®', trade: '™',
  euro: '€', times: '×', divide: '÷', minus: '−', shy: char(0xad), thinsp: char(0x2009), ensp: char(0x2002), emsp: char(0x2003),
};

/**
 * Text with its character references decoded once: `&amp;lt;` gives `&lt;`, never `<`. A
 * reference that names no character is kept as written.
 */
export function decodeEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]{1,31}));?/gu, (whole, decimal?: string, hex?: string, name?: string) => {
    if (name !== undefined) return Object.hasOwn(NAMED, name) ? (NAMED[name] ?? whole) : whole;
    const code = decimal !== undefined ? Number(decimal) : parseInt(hex ?? '', 16);
    // NUL, surrogates and numbers past Unicode are not characters.
    if (code === 0 || (code >= 0xd800 && code <= 0xdfff) || code > 0x10ffff) return char(0xfffd);
    return String.fromCodePoint(code);
  });
}

/** Whitespace runs as one space, trimmed; undefined for anything blank or not a string. */
export function squeeze(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/\s+/gu, ' ').trim();
  return text === '' ? undefined : text;
}

/** Text as a page writes it, decoded and squeezed; undefined for anything blank or not a string. */
export function cleanText(value: unknown): string | undefined {
  return typeof value === 'string' ? squeeze(decodeEntities(value)) : undefined;
}

/** The text of `<script id="__NEXT_DATA__">`, undefined when the page has none. */
export function nextDataText(html: string): string | undefined {
  for (const tag of scanTags(html)) {
    if (tag.name === 'script' && tag.attributes.get('id') === '__NEXT_DATA__') return tag.text;
  }
  return undefined;
}

/** `__NEXT_DATA__`'s JSON, undefined when it is absent or not JSON. */
export function parseNextData(text: string | undefined): unknown {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** What a page says about itself: its Next.js data and the title in its head. */
export interface PageSource {
  /** `__NEXT_DATA__`, parsed; undefined when the page has none that reads as JSON. */
  data: unknown;
  /** `og:title`, or else `<title>`, decoded and trimmed. */
  title?: string;
}

/** A page's source from its HTML. */
export function pageSource(html: string): PageSource {
  let data: unknown;
  let ogTitle: string | undefined;
  let title: string | undefined;
  for (const tag of scanTags(html)) {
    if (tag.name === 'script' && data === undefined && tag.attributes.get('id') === '__NEXT_DATA__') data = parseNextData(tag.text);
    else if (tag.name === 'title' && title === undefined) title = cleanText(tag.text);
    // Attribute values come decoded; the text of `<title>` does not.
    else if (tag.name === 'meta' && ogTitle === undefined && tag.attributes.get('property') === 'og:title') ogTitle = squeeze(tag.attributes.get('content'));
  }
  const best = ogTitle ?? title;
  return best === undefined ? { data } : { data, title: best };
}

// ---- Reading the data defensively ----

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The value at `path` inside `value`, or undefined as soon as one step is missing. */
export function at(value: unknown, ...path: string[]): unknown {
  let current = value;
  for (const name of path) {
    if (!isRecord(current)) return undefined;
    current = current[name];
  }
  return current;
}

/** The records of an array; anything else gives none. */
export function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

/** Texts without repeats, in order of first appearance. */
export function unique(texts: Iterable<string | undefined>): string[] {
  const seen = new Set<string>();
  for (const text of texts) if (text !== undefined) seen.add(text);
  return [...seen];
}

// ---- Whose data it is ----

/**
 * The path `__NEXT_DATA__` was rendered for: its route (`page`, such as `/enciclopedia/[slug]`)
 * with the route's parameters from `query` put in. Undefined when either is missing or a
 * parameter has no value. Next.js leaves this script as it was when the page navigates within
 * itself, so this is what tells whether the data still belongs to the address shown.
 */
export function nextDataPath(data: unknown): string | undefined {
  const page = at(data, 'page');
  const query = at(data, 'query');
  if (typeof page !== 'string' || !page.startsWith('/') || !isRecord(query)) return undefined;
  const segments: string[] = [];
  for (const segment of page.split('/').filter((part) => part !== '')) {
    const parameter = /^\[(\[)?(\.\.\.)?([^\]]+)\]\]?$/u.exec(segment);
    if (parameter === null) {
      segments.push(segment);
      continue;
    }
    const [, optional, rest, name = ''] = parameter;
    const value = query[name];
    if (rest !== undefined) {
      const parts = Array.isArray(value) ? value : typeof value === 'string' ? [value] : undefined;
      if (parts === undefined && optional !== undefined) continue;
      if (parts === undefined || parts.length === 0 || !parts.every((part) => typeof part === 'string' && part !== '')) return undefined;
      segments.push(...parts.map((part) => encodeURIComponent(String(part))));
    } else {
      if (typeof value !== 'string' || value === '') return undefined;
      segments.push(encodeURIComponent(value));
    }
  }
  return `/${segments.join('/')}`;
}
