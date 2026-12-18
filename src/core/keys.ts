// Canonical keys (BRIEF.md section 6): one page, one key, whatever form of its address was
// visited. The key is identity only; `url` is an address that opens. Pure functions that never
// throw: URLs come from the browser, from Chrome's history and from imported files.

import { matchSite, type CustomSite } from './sites';
import type { PageKind, SiteId } from './types';

/** What a URL says about the page it shows. */
export interface PageIdentity {
  /** `wiki:<lang>:<Title>`, `treccani:<path>`, `ilpost:<path>` or `web:<host>/<path>?<query>`. */
  key: string;
  site: SiteId;
  kind: PageKind;
  /** The Wikipedia edition; `it` for Treccani and Il Post; absent for custom sites. */
  lang?: string;
  /** Read from the address, until the page's own title is known. The same for every form of a key. */
  title: string;
  url: string;
}

/**
 * The page a URL shows, or null when it is not a page of a tracked site: another host, a
 * scheme other than http(s), or an address that only redirects (`https://it.wikipedia.org/`).
 * `custom` is the owner's registry of added sites.
 */
export function identifyPage(url: unknown, custom: readonly CustomSite[] = []): PageIdentity | null {
  if (typeof url !== 'string') return null;
  try {
    return identify(url, custom);
  } catch {
    // Nothing below is expected to throw; this keeps the promise for inputs nobody foresaw.
    return null;
  }
}

/**
 * The page a key names, as if an address of it had been visited: what a redirect's target gets
 * when only its key is known. Null when no address gives the key back, for example a custom
 * site that is no longer in `custom`.
 */
export function identifyKey(key: string, custom: readonly CustomSite[] = []): PageIdentity | null {
  for (const url of addressesOfKey(key)) {
    const identity = identifyPage(url, custom);
    if (identity?.key === key) return identity;
  }
  return null;
}

// Addresses that may give `key` back; `identifyKey` keeps the first that does.
function addressesOfKey(key: string): string[] {
  const colon = key.indexOf(':');
  const rest = key.slice(colon + 1);
  const path = (host: string): string => {
    const segments = rest === '' ? [] : rest.split('/');
    const last = segments.at(-1);
    // Entries and articles are addressed with a trailing slash, magazine articles end in `.html`.
    const slash = last === undefined || last.endsWith('.html') ? '' : '/';
    return `https://${host}/${segments.map((segment) => encodeURIComponent(segment)).join('/')}${slash}`;
  };
  switch (key.slice(0, colon)) {
    case 'wiki': {
      const second = rest.indexOf(':');
      const base = `https://${rest.slice(0, second)}.wikipedia.org`;
      const title = rest.slice(second + 1);
      const addresses = [`${base}/wiki/${wikiUrlEncode(title)}`];
      const action = /^(.*)\?action=([^?]*)$/.exec(title);
      if (action) {
        const [, page = '', name = ''] = action;
        addresses.unshift(`${base}/w/index.php?title=${wikiUrlEncode(page)}&action=${encodeURIComponent(name)}`);
      }
      return addresses;
    }
    case 'treccani':
      return [path('www.treccani.it')];
    case 'ilpost':
      return [path('www.ilpost.it')];
    case 'web':
      return [`https://${rest}`];
    default:
      return [];
  }
}

function identify(text: string, custom: readonly CustomSite[]): PageIdentity | null {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const match = matchSite(url.host, custom);
  if (match === null) return null;
  switch (match.site) {
    case 'wikipedia':
      return wikipediaPage(url, match.lang);
    case 'treccani':
      return treccaniPage(url);
    case 'ilpost':
      return ilpostPage(url);
    case 'custom':
      return customPage(url);
  }
}

// ---------------------------------------------------------------------------------------------
// Wikipedia: `wiki:<lang>:<Title>`

function wikipediaPage(url: URL, lang: string): PageIdentity | null {
  const query = parseQuery(url.search);
  let raw: string | null = null;
  if (url.pathname.startsWith('/wiki/')) {
    raw = decodePercent(url.pathname.slice('/wiki/'.length));
  } else if (url.pathname === '/w/index.php') {
    const title = query.get('title');
    if (title !== undefined) raw = title;
    else if (query.has('search')) raw = 'Special:Search';
  }
  if (raw === null) return null;

  const parsed = normalizeTitle(raw, lang);
  if (parsed === null) return null;
  const { title, namespaced } = parsed;

  // An edit form or a page history is not a reading of the article, and must not count as one.
  let action = (query.get('action') ?? 'view').trim().toLowerCase();
  if (query.has('veaction')) action = 'edit';
  const viewed = action === '' || action === 'view';

  const encoded = wikiUrlEncode(title);
  const base = `https://${lang}.wikipedia.org`;
  const kind: PageKind = viewed && !namespaced && !isMainPage(title, lang) ? 'article' : 'other';
  return {
    key: viewed ? `wiki:${lang}:${title}` : `wiki:${lang}:${title}?action=${action}`,
    site: 'wikipedia',
    kind,
    lang,
    title,
    url: viewed ? `${base}/wiki/${encoded}` : `${base}/w/index.php?title=${encoded}&action=${encodeURIComponent(action)}`,
  };
}

// MediaWiki's own title rules, as far as an address can show them: `_` is a space, runs of
// spaces are one, a leading colon only forces the main namespace, a `#` starts a section, and
// the first letter is upper case (in the namespace name and after it).
function normalizeTitle(raw: string, lang: string): { title: string; namespaced: boolean } | null {
  let title = raw;
  const hash = title.indexOf('#');
  if (hash >= 0) title = title.slice(0, hash);
  title = title.replace(WHITESPACE_RUN, ' ').trim().normalize('NFC');
  if (title.startsWith(':')) title = title.slice(1).trim();
  if (title === '') return null;

  const colon = title.indexOf(':');
  if (colon > 0) {
    const prefix = title.slice(0, colon).trim();
    if (isNamespace(prefix, lang)) {
      return { title: `${upperFirst(prefix)}:${upperFirst(title.slice(colon + 1).trim())}`, namespaced: true };
    }
  }
  return { title: upperFirst(title), namespaced: false };
}

// The whitespace MediaWiki folds into one space in titles: `_`, the space separators (U+0020,
// U+00A0, U+1680, U+2000 to U+200A, U+202F, U+205F, U+3000), U+2028, U+2029 and U+180E.
const WHITESPACE_RUN = /[_\p{Zs}\p{Zl}\p{Zp}\u{180E}]+/gu;

function upperFirst(text: string): string {
  const first = text.codePointAt(0);
  if (first === undefined) return text;
  const letter = String.fromCodePoint(first);
  const upper = letter.toUpperCase();
  // `ß` would become `SS`: MediaWiki keeps such letters as they are.
  const head = upper.codePointAt(0);
  if (head === undefined || String.fromCodePoint(head) !== upper) return text;
  return upper + text.slice(letter.length);
}

// Namespaces whose pages are not articles. The canonical English names work on every edition;
// a localised name only on its own, so that an English article called "Discussion: …" stays an
// article. An edition not listed here gets every name: enrichment's namespace corrects it.
// Lower case, `_` for spaces. Started from v1's WIKI_NS_PREFIXES.
const CANONICAL_NAMESPACES = [
  'media', 'special', 'talk', 'user', 'user_talk', 'project', 'project_talk', 'wikipedia', 'wikipedia_talk',
  'file', 'file_talk', 'image', 'image_talk', 'mediawiki', 'mediawiki_talk', 'template', 'template_talk',
  'help', 'help_talk', 'category', 'category_talk', 'module', 'module_talk', 'timedtext', 'timedtext_talk',
  'gadget', 'gadget_talk', 'gadget_definition', 'gadget_definition_talk', 'topic',
];

const LOCAL_NAMESPACES: Readonly<Record<string, readonly string[]>> = {
  en: ['portal', 'portal_talk', 'book', 'book_talk', 'draft', 'draft_talk', 'wp', 'wt'],
  simple: ['portal', 'portal_talk', 'book', 'book_talk', 'draft', 'draft_talk', 'wp', 'wt'],
  it: [
    'speciale', 'discussione', 'utente', 'discussioni_utente', 'discussioni_wikipedia', 'discussioni_file',
    'discussioni_mediawiki', 'discussioni_template', 'aiuto', 'discussioni_aiuto', 'categoria',
    'discussioni_categoria', 'portale', 'discussioni_portale', 'progetto', 'discussioni_progetto', 'modulo',
    'discussioni_modulo',
    // As v1 had them.
    'utente_discussione', 'wikipedia_discussione', 'file_discussione', 'mediawiki_discussione',
    'template_discussione', 'aiuto_discussione', 'portale_discussione', 'progetto_discussione', 'modulo_discussione',
  ],
  de: [
    'spezial', 'diskussion', 'benutzer', 'benutzer_diskussion', 'benutzerin', 'benutzerin_diskussion',
    'wikipedia_diskussion', 'datei', 'datei_diskussion', 'bild', 'vorlage', 'vorlage_diskussion', 'hilfe',
    'hilfe_diskussion', 'kategorie', 'kategorie_diskussion', 'portal', 'portal_diskussion',
  ],
  fr: [
    'spécial', 'discussion', 'utilisateur', 'utilisateur_discussion', 'utilisatrice', 'utilisatrice_discussion',
    'wikipédia', 'discussion_wikipédia', 'fichier', 'fichier_discussion', 'modèle', 'modèle_discussion', 'aide',
    'aide_discussion', 'catégorie', 'catégorie_discussion', 'portail', 'portail_discussion', 'projet',
    'discussion_projet',
  ],
  es: [
    'especial', 'discusión', 'usuario', 'usuario_discusión', 'usuaria', 'usuaria_discusión',
    'wikipedia_discusión', 'archivo', 'archivo_discusión', 'plantilla', 'plantilla_discusión', 'ayuda',
    'ayuda_discusión', 'categoría', 'categoría_discusión', 'portal', 'portal_discusión', 'wikiproyecto',
  ],
  pt: [
    'especial', 'discussão', 'utilizador', 'utilizador_discussão', 'usuário', 'usuário_discussão', 'wikipédia',
    'wikipédia_discussão', 'ficheiro', 'ficheiro_discussão', 'arquivo', 'predefinição', 'predefinição_discussão',
    'ajuda', 'ajuda_discussão', 'categoria', 'categoria_discussão', 'portal', 'portal_discussão',
  ],
};

const CANONICAL_SET = new Set(CANONICAL_NAMESPACES);
const LOCAL_SETS = new Map(Object.entries(LOCAL_NAMESPACES).map(([lang, names]) => [lang, new Set(names)]));
const EVERY_LOCAL_NAME = new Set(Object.values(LOCAL_NAMESPACES).flat());

function isNamespace(prefix: string, lang: string): boolean {
  const name = prefix.toLowerCase().replaceAll(' ', '_');
  if (CANONICAL_SET.has(name)) return true;
  return (LOCAL_SETS.get(lang) ?? EVERY_LOCAL_NAME).has(name);
}

// Main pages in the main namespace; the others (`Wikipedia:Hauptseite`) are namespaced anyway.
const MAIN_PAGES: Readonly<Record<string, string>> = { it: 'Pagina principale' };

function isMainPage(title: string, lang: string): boolean {
  return title === 'Main Page' || MAIN_PAGES[lang] === title;
}

// MediaWiki's wfUrlencode: `_` for spaces, and a few characters left readable.
function wikiUrlEncode(title: string): string {
  return encodeURIComponent(title.replaceAll(' ', '_')).replace(/%(?:3A|2F|2C|3B|40|24)/g, (sequence) =>
    decodeURIComponent(sequence),
  );
}

// ---------------------------------------------------------------------------------------------
// Treccani: `treccani:<section>/<slug>`

// An entry: one segment under a work's section; its slug has no `_` but the one opening the
// work, `entropia_(enciclopedia-della-scienza-e-della-tecnica)`. Anything else with an `_`
// (`scienze_naturali_e_matematiche`) is a category listing.
const TRECCANI_SLUG = /^[^_]+(?:_\([^_]+\))?$/;
const TRECCANI_ENTRY_SECTIONS = new Set(['enciclopedia', 'vocabolario']);

function treccaniPage(url: URL): PageIdentity {
  // Treccani answers any letter case with the same page, so the key folds it.
  const segments = pathSegments(url.pathname).map((segment) => segment.toLowerCase());
  const [section = '', slug = ''] = segments;
  const last = segments.at(-1);
  let kind: PageKind = 'other';
  let title = last === undefined ? 'Treccani' : words(last);
  if (segments.length === 2 && TRECCANI_ENTRY_SECTIONS.has(section) && TRECCANI_SLUG.test(slug)) {
    kind = 'article';
    title = words(slug.replace(/_\(.*$/, ''));
  } else if (section === 'magazine' && segments.length > 1 && last?.endsWith('.html') === true) {
    // Magazine articles end in `.html`; its home and its listings end in a slash.
    kind = 'article';
    title = words(last.slice(0, -'.html'.length));
  }
  return {
    key: `treccani:${segments.join('/')}`,
    site: 'treccani',
    kind,
    lang: 'it',
    title,
    url: `https://www.treccani.it${url.pathname}`,
  };
}

// ---------------------------------------------------------------------------------------------
// Il Post: `ilpost:<yyyy>/<mm>/<dd>/<slug>`, with a blog's name before the date when there is one

const ILPOST_ARTICLE = /^(?:[^/]+\/)?\d{4}\/(?:0[1-9]|1[0-2])\/(?:0[1-9]|[12]\d|3[01])\/[^/]+$/;

function ilpostPage(url: URL): PageIdentity {
  const segments = pathSegments(url.pathname).map((segment) => segment.toLowerCase());
  const path = segments.join('/');
  const article = ILPOST_ARTICLE.test(path);
  const last = segments.at(-1);
  return {
    key: `ilpost:${path}`,
    site: 'ilpost',
    kind: article ? 'article' : 'other',
    lang: 'it',
    title: last === undefined ? 'Il Post' : words(last),
    url: `https://www.ilpost.it${url.pathname}`,
  };
}

// ---------------------------------------------------------------------------------------------
// Custom sites: `web:<host>/<path>?<query>`

// Parameters that follow the visitor rather than name the page.
function isTrackingParameter(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.startsWith('utm_') || lower === 'fbclid' || lower === 'gclid';
}

function customPage(url: URL): PageIdentity {
  const host = url.host.startsWith('www.') && url.host.length > 4 ? url.host.slice(4) : url.host;
  const path = upperEscapes(url.pathname === '' ? '/' : url.pathname);
  const kept = rawPairs(url.search).filter((pair) => !isTrackingParameter(formDecode(pair.name)));
  // The same parameters in another order are the same page.
  const sorted = [...kept]
    .map((pair) => ({ name: upperEscapes(pair.name), raw: upperEscapes(pair.raw) }))
    .sort((a, b) => compare(a.name, b.name) || compare(a.raw, b.raw));
  const keyQuery = sorted.length === 0 ? '' : `?${sorted.map((pair) => pair.raw).join('&')}`;
  const urlQuery = kept.length === 0 ? '' : `?${kept.map((pair) => pair.raw).join('&')}`;
  return {
    key: `web:${host}${path}${keyQuery}`,
    site: 'custom',
    kind: path === '/' && keyQuery === '' ? 'other' : 'article',
    title: `${host}${decodePercent(path === '/' ? '' : path)}`,
    url: `${url.protocol}//${url.host}${url.pathname}${urlQuery}`,
  };
}

function compare(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

// ---------------------------------------------------------------------------------------------
// Decoding

// Path segments, percent-decoded and in NFC, without the empty ones that doubled or trailing
// slashes leave.
function pathSegments(pathname: string): string[] {
  return pathname
    .split('/')
    .map((segment) => decodePercent(segment).normalize('NFC'))
    .filter((segment) => segment !== '');
}

function words(slug: string): string {
  return slug.replace(/[-_]+/g, ' ').trim();
}

// Percent-decodes as much as is valid UTF-8. A malformed escape (`%E0%A4%A`, `%zz`, a lone `%`)
// is kept as written, with its hex digits in upper case, so two addresses that differ only in
// the case of such an escape still agree.
function decodePercent(text: string): string {
  if (!text.includes('%')) return text;
  try {
    return decodeURIComponent(text);
  } catch {
    return text.replace(/(?:%[0-9A-Fa-f]{2})+/g, decodeEscapes);
  }
}

// A run of `%XX` escapes, decoded one UTF-8 sequence at a time; bytes that start no valid
// sequence are kept as escapes.
function decodeEscapes(run: string): string {
  try {
    return decodeURIComponent(run);
  } catch {
    // Decoded below, sequence by sequence.
  }
  const count = run.length / 3;
  let out = '';
  let i = 0;
  while (i < count) {
    const byte = Number.parseInt(run.slice(i * 3 + 1, i * 3 + 3), 16);
    const length = byte < 0x80 ? 1 : byte >> 5 === 0b110 ? 2 : byte >> 4 === 0b1110 ? 3 : byte >> 3 === 0b11110 ? 4 : 0;
    if (length > 0 && i + length <= count) {
      try {
        out += decodeURIComponent(run.slice(i * 3, (i + length) * 3));
        i += length;
        continue;
      } catch {
        // Not a valid sequence: keep its first byte as an escape and go on.
      }
    }
    out += run.slice(i * 3, i * 3 + 3).toUpperCase();
    i += 1;
  }
  return out;
}

function upperEscapes(text: string): string {
  return text.replace(/%[0-9a-f]{2}/gi, (escape) => escape.toUpperCase());
}

function formDecode(text: string): string {
  return decodePercent(text.replaceAll('+', ' '));
}

interface RawPair {
  /** The name as written, still encoded. */
  name: string;
  /** `name=value` as written. */
  raw: string;
}

function rawPairs(search: string): RawPair[] {
  const query = search.startsWith('?') ? search.slice(1) : search;
  if (query === '') return [];
  return query
    .split('&')
    .filter((raw) => raw !== '')
    .map((raw) => {
      const equals = raw.indexOf('=');
      return { name: equals < 0 ? raw : raw.slice(0, equals), raw };
    });
}

// The query as MediaWiki reads it: form-decoded, and the last value of a name wins, as in PHP.
function parseQuery(search: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const { name, raw } of rawPairs(search)) values.set(formDecode(name), formDecode(raw.slice(name.length + 1)));
  return values;
}
