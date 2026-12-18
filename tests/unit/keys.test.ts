// Canonical keys (BRIEF.md section 6, PLAN.md task 1.1): every rule of the section, one URL per
// row, and the promise that no input makes the function throw.

import { describe, expect, it } from 'vitest';
import { identifyPage, type PageIdentity } from '../../src/core/keys';
import type { CustomSite } from '../../src/core/sites';
import type { PageKind } from '../../src/core/types';

const CUSTOM: CustomSite[] = [{ host: 'example.org' }, { host: 'localhost:8080' }];

interface Row {
  /** What the row checks. */
  rule: string;
  url: string;
  /** Null when the URL is not a page of a tracked site. */
  key: string | null;
  kind?: PageKind;
  lang?: string;
  title?: string;
  /** The address `url` should give back. */
  opens?: string;
}

const WIKIPEDIA: Row[] = [
  { rule: 'an article', url: 'https://it.wikipedia.org/wiki/Roma', key: 'wiki:it:Roma', kind: 'article', lang: 'it', title: 'Roma', opens: 'https://it.wikipedia.org/wiki/Roma' },
  { rule: 'the language is part of the key', url: 'https://en.wikipedia.org/wiki/Roma', key: 'wiki:en:Roma', kind: 'article', lang: 'en', opens: 'https://en.wikipedia.org/wiki/Roma' },
  { rule: 'the mobile host is the desktop one', url: 'https://it.m.wikipedia.org/wiki/Roma', key: 'wiki:it:Roma', kind: 'article', lang: 'it', opens: 'https://it.wikipedia.org/wiki/Roma' },
  { rule: 'index.php?title= is /wiki/', url: 'https://it.wikipedia.org/w/index.php?title=Roma', key: 'wiki:it:Roma', kind: 'article', opens: 'https://it.wikipedia.org/wiki/Roma' },
  { rule: 'the fragment is dropped', url: 'https://it.wikipedia.org/wiki/Roma#Storia', key: 'wiki:it:Roma', kind: 'article' },
  { rule: 'mobile, index.php, an old revision and a section at once', url: 'https://it.m.wikipedia.org/w/index.php?title=Roma&oldid=139981&uselang=en#Storia', key: 'wiki:it:Roma', kind: 'article' },
  { rule: 'the query is dropped, http is https', url: 'http://it.wikipedia.org/wiki/Roma?wprov=sfla1', key: 'wiki:it:Roma', kind: 'article', opens: 'https://it.wikipedia.org/wiki/Roma' },
  { rule: 'the host is case-insensitive', url: 'https://IT.Wikipedia.ORG/wiki/Roma', key: 'wiki:it:Roma', kind: 'article' },
  { rule: 'the first letter is upper-cased', url: 'https://it.wikipedia.org/wiki/roma', key: 'wiki:it:Roma', kind: 'article', title: 'Roma' },
  { rule: 'percent-decoded, `_` to space', url: 'https://it.wikipedia.org/wiki/Citt%C3%A0_del_Vaticano', key: 'wiki:it:Città del Vaticano', kind: 'article', title: 'Città del Vaticano', opens: 'https://it.wikipedia.org/wiki/Citt%C3%A0_del_Vaticano' },
  { rule: 'a raw non-ASCII path', url: 'https://it.wikipedia.org/wiki/Città_del_Vaticano', key: 'wiki:it:Città del Vaticano', kind: 'article' },
  { rule: 'NFC: a decomposed accent', url: 'https://it.wikipedia.org/wiki/Citta%CC%80_del_Vaticano', key: 'wiki:it:Città del Vaticano', kind: 'article' },
  { rule: '`+` is a space in index.php\'s query', url: 'https://it.wikipedia.org/w/index.php?title=Citt%C3%A0+del+Vaticano', key: 'wiki:it:Città del Vaticano', kind: 'article' },
  { rule: 'the last title of the query wins, as in PHP', url: 'https://it.wikipedia.org/w/index.php?title=Milano&title=Roma', key: 'wiki:it:Roma', kind: 'article' },
  { rule: 'a slash belongs to the title', url: 'https://it.wikipedia.org/wiki/AC/DC', key: 'wiki:it:AC/DC', kind: 'article', opens: 'https://it.wikipedia.org/wiki/AC/DC' },
  { rule: '`+` is a plus in the path', url: 'https://en.wikipedia.org/wiki/C++', key: 'wiki:en:C++', kind: 'article', opens: 'https://en.wikipedia.org/wiki/C%2B%2B' },
  { rule: 'an escaped plus', url: 'https://en.wikipedia.org/wiki/C%2B%2B', key: 'wiki:en:C++', kind: 'article' },
  { rule: 'an escaped plus in the query', url: 'https://en.wikipedia.org/w/index.php?title=C%2B%2B', key: 'wiki:en:C++', kind: 'article' },
  { rule: 'malformed: a `%` that starts no escape', url: 'https://it.wikipedia.org/wiki/100%_cotone', key: 'wiki:it:100% cotone', kind: 'article', title: '100% cotone' },
  { rule: 'malformed: a truncated UTF-8 sequence', url: 'https://it.wikipedia.org/wiki/Caf%C3_bar', key: 'wiki:it:Caf%C3 bar', kind: 'article' },
  { rule: 'malformed: the same, in lower-case hex', url: 'https://it.wikipedia.org/wiki/Caf%c3_bar', key: 'wiki:it:Caf%C3 bar', kind: 'article' },
  { rule: 'malformed: what is valid is still decoded', url: 'https://it.wikipedia.org/wiki/%E0%A4%A_%C3%A0', key: 'wiki:it:%E0%A4%A à', kind: 'article' },
  { rule: 'malformed: an encoded surrogate', url: 'https://it.wikipedia.org/wiki/X%ED%A0%80', key: 'wiki:it:X%ED%A0%80', kind: 'article' },
  { rule: 'malformed: a lone `%`', url: 'https://it.wikipedia.org/wiki/%', key: 'wiki:it:%', kind: 'article', opens: 'https://it.wikipedia.org/wiki/%25' },
  { rule: 'runs of `_` and spaces are one space, trimmed', url: 'https://it.wikipedia.org/wiki/__Roma__antica_', key: 'wiki:it:Roma antica', kind: 'article' },
  { rule: 'a no-break space is a space', url: 'https://it.wikipedia.org/wiki/Roma%C2%A0antica', key: 'wiki:it:Roma antica', kind: 'article' },
  { rule: 'a leading colon only forces the main namespace', url: 'https://it.wikipedia.org/wiki/:Roma', key: 'wiki:it:Roma', kind: 'article' },
  { rule: 'an escaped `#` starts a section', url: 'https://it.wikipedia.org/wiki/Roma%23Storia', key: 'wiki:it:Roma', kind: 'article' },
  { rule: 'upper-casing a letter that has a capital', url: 'https://fr.wikipedia.org/wiki/%C3%A9cole', key: 'wiki:fr:École', kind: 'article' },
  { rule: '`ß` stays `ß`, as in MediaWiki', url: 'https://de.wikipedia.org/wiki/%C3%9F', key: 'wiki:de:ß', kind: 'article' },
  { rule: 'simple English is an edition', url: 'https://simple.wikipedia.org/wiki/Rome', key: 'wiki:simple:Rome', kind: 'article', lang: 'simple' },
  { rule: 'a hyphenated language code, mobile', url: 'https://zh-yue.m.wikipedia.org/wiki/%E7%BE%85%E9%A6%AC', key: 'wiki:zh-yue:羅馬', kind: 'article', lang: 'zh-yue' },
  { rule: 'a talk page is other', url: 'https://it.wikipedia.org/wiki/Discussione:Roma', key: 'wiki:it:Discussione:Roma', kind: 'other' },
  { rule: 'a namespace in lower case', url: 'https://it.wikipedia.org/wiki/discussione:roma', key: 'wiki:it:Discussione:Roma', kind: 'other' },
  { rule: 'a search is other, its query dropped', url: 'https://it.wikipedia.org/wiki/Speciale:Ricerca?search=roma&go=Vai', key: 'wiki:it:Speciale:Ricerca', kind: 'other' },
  { rule: 'a category is other', url: 'https://it.wikipedia.org/wiki/Categoria:Storia_di_Roma', key: 'wiki:it:Categoria:Storia di Roma', kind: 'other' },
  { rule: 'a canonical namespace on another edition', url: 'https://it.wikipedia.org/wiki/Special:Random', key: 'wiki:it:Special:Random', kind: 'other' },
  { rule: 'a talk page in English', url: 'https://en.wikipedia.org/wiki/Talk:Rome', key: 'wiki:en:Talk:Rome', kind: 'other' },
  { rule: 'an English project shortcut', url: 'https://en.wikipedia.org/wiki/WP:NPOV', key: 'wiki:en:WP:NPOV', kind: 'other' },
  { rule: 'a French namespace is not one in English', url: 'https://en.wikipedia.org/wiki/Discussion:_A_Novel', key: 'wiki:en:Discussion: A Novel', kind: 'article' },
  { rule: 'it is one in French', url: 'https://fr.wikipedia.org/wiki/Discussion:Rome', key: 'wiki:fr:Discussion:Rome', kind: 'other' },
  { rule: 'an edition without its own list gets every name', url: 'https://la.wikipedia.org/wiki/Categoria:Roma', key: 'wiki:la:Categoria:Roma', kind: 'other' },
  { rule: 'the Italian main page is other', url: 'https://it.wikipedia.org/wiki/Pagina_principale', key: 'wiki:it:Pagina principale', kind: 'other' },
  { rule: 'the English main page is other', url: 'https://en.m.wikipedia.org/wiki/Main_Page', key: 'wiki:en:Main Page', kind: 'other' },
  { rule: 'a page history is other, and not the article', url: 'https://it.wikipedia.org/w/index.php?title=Roma&action=history', key: 'wiki:it:Roma?action=history', kind: 'other', title: 'Roma', opens: 'https://it.wikipedia.org/w/index.php?title=Roma&action=history' },
  { rule: 'an edit form is other', url: 'https://it.wikipedia.org/w/index.php?title=Roma&action=edit&section=2', key: 'wiki:it:Roma?action=edit', kind: 'other' },
  { rule: 'an action on /wiki/', url: 'https://it.m.wikipedia.org/wiki/Roma?action=EDIT', key: 'wiki:it:Roma?action=edit', kind: 'other' },
  { rule: 'the visual editor is an edit form', url: 'https://it.wikipedia.org/wiki/Roma?veaction=editsource', key: 'wiki:it:Roma?action=edit', kind: 'other' },
  { rule: 'action=view is the article', url: 'https://it.wikipedia.org/w/index.php?title=Roma&action=view', key: 'wiki:it:Roma', kind: 'article' },
  { rule: 'a search through index.php', url: 'https://it.wikipedia.org/w/index.php?search=Roma&title=Speciale%3ARicerca&go=Vai', key: 'wiki:it:Speciale:Ricerca', kind: 'other' },
  { rule: 'a search without a title', url: 'https://it.wikipedia.org/w/index.php?search=roma', key: 'wiki:it:Special:Search', kind: 'other' },
  { rule: 'the root only redirects', url: 'https://it.wikipedia.org/', key: null },
  { rule: 'an empty title only redirects', url: 'https://it.wikipedia.org/wiki/', key: null },
  { rule: 'index.php with no title', url: 'https://it.wikipedia.org/w/index.php?curid=2463', key: null },
  { rule: 'the portal is no edition', url: 'https://www.wikipedia.org/', key: null },
  { rule: 'the API is not a page', url: 'https://it.wikipedia.org/w/api.php?action=query&titles=Roma', key: null },
  { rule: 'a sister project', url: 'https://it.wikiquote.org/wiki/Roma', key: null },
  { rule: 'a look-alike host', url: 'https://wikipedia.example/wiki/Roma', key: null },
  { rule: 'a host below an edition', url: 'https://a.b.it.wikipedia.org/wiki/Roma', key: null },
];

const TRECCANI: Row[] = [
  { rule: 'an encyclopedia entry', url: 'https://www.treccani.it/enciclopedia/entropia/', key: 'treccani:enciclopedia/entropia', kind: 'article', lang: 'it', title: 'entropia', opens: 'https://www.treccani.it/enciclopedia/entropia/' },
  { rule: 'letter case is folded', url: 'https://www.treccani.it/enciclopedia/Entropia/', key: 'treccani:enciclopedia/entropia', kind: 'article', title: 'entropia', opens: 'https://www.treccani.it/enciclopedia/Entropia/' },
  { rule: 'no trailing slash, bare host', url: 'https://treccani.it/enciclopedia/entropia', key: 'treccani:enciclopedia/entropia', kind: 'article' },
  { rule: 'fragment and query dropped', url: 'https://www.treccani.it/enciclopedia/entropia/?utm_source=x#par1', key: 'treccani:enciclopedia/entropia', kind: 'article' },
  { rule: 'the work in `_(…)` is kept', url: 'https://www.treccani.it/enciclopedia/entropia_(Enciclopedia-della-Scienza-e-della-Tecnica)/', key: 'treccani:enciclopedia/entropia_(enciclopedia-della-scienza-e-della-tecnica)', kind: 'article', title: 'entropia' },
  { rule: 'the work with escaped parentheses', url: 'https://www.treccani.it/enciclopedia/entropia_%28Enciclopedia-della-Scienza-e-della-Tecnica%29/', key: 'treccani:enciclopedia/entropia_(enciclopedia-della-scienza-e-della-tecnica)', kind: 'article' },
  { rule: 'another work is another page', url: 'https://www.treccani.it/enciclopedia/entropia_(Enciclopedia-Italiana)/', key: 'treccani:enciclopedia/entropia_(enciclopedia-italiana)', kind: 'article' },
  { rule: 'a dictionary entry', url: 'https://www.treccani.it/vocabolario/entropia/', key: 'treccani:vocabolario/entropia', kind: 'article' },
  { rule: 'hyphens in a headword', url: 'https://www.treccani.it/enciclopedia/dante-alighieri/', key: 'treccani:enciclopedia/dante-alighieri', kind: 'article', title: 'dante alighieri' },
  { rule: 'a category listing, two levels', url: 'https://www.treccani.it/enciclopedia/scienze_naturali_e_matematiche/fisica/', key: 'treccani:enciclopedia/scienze_naturali_e_matematiche/fisica', kind: 'other' },
  { rule: 'a category listing, one level: an `_` not opening a work', url: 'https://www.treccani.it/enciclopedia/scienze_naturali_e_matematiche/', key: 'treccani:enciclopedia/scienze_naturali_e_matematiche', kind: 'other' },
  { rule: 'a search', url: 'https://www.treccani.it/enciclopedia/ricerca/entropia/', key: 'treccani:enciclopedia/ricerca/entropia', kind: 'other' },
  { rule: 'a tag', url: 'https://www.treccani.it/enciclopedia/tag/fisica/', key: 'treccani:enciclopedia/tag/fisica', kind: 'other' },
  { rule: 'the home page', url: 'https://www.treccani.it/', key: 'treccani:', kind: 'other', title: 'Treccani' },
  { rule: 'a magazine article', url: 'https://www.treccani.it/magazine/lingua_italiana/articoli/scritto_e_parlato/Tartaglione.html', key: 'treccani:magazine/lingua_italiana/articoli/scritto_e_parlato/tartaglione.html', kind: 'article', title: 'tartaglione' },
  { rule: 'a magazine listing', url: 'https://www.treccani.it/magazine/lingua_italiana/articoli/parole/', key: 'treccani:magazine/lingua_italiana/articoli/parole', kind: 'other' },
  { rule: 'a section outside the works', url: 'https://www.treccani.it/catalogo/', key: 'treccani:catalogo', kind: 'other' },
  { rule: 'another Treccani host is not tracked', url: 'https://scuola.treccani.it/enciclopedia/entropia/', key: null },
  { rule: 'a look-alike host', url: 'https://www.treccani.it.example/enciclopedia/entropia/', key: null },
];

const ILPOST: Row[] = [
  { rule: 'an article', url: 'https://www.ilpost.it/2026/01/02/legge-di-bilancio/', key: 'ilpost:2026/01/02/legge-di-bilancio', kind: 'article', lang: 'it', title: 'legge di bilancio', opens: 'https://www.ilpost.it/2026/01/02/legge-di-bilancio/' },
  { rule: 'no trailing slash, bare host', url: 'https://ilpost.it/2026/01/02/legge-di-bilancio', key: 'ilpost:2026/01/02/legge-di-bilancio', kind: 'article' },
  { rule: 'fragment and query dropped', url: 'https://www.ilpost.it/2026/01/02/legge-di-bilancio/?utm_source=newsletter#commenti', key: 'ilpost:2026/01/02/legge-di-bilancio', kind: 'article' },
  { rule: 'a blog prefix is kept', url: 'https://www.ilpost.it/giuliasiviero/2016/03/08/festa-della-donna/', key: 'ilpost:giuliasiviero/2016/03/08/festa-della-donna', kind: 'article' },
  { rule: 'without the blog, another page', url: 'https://www.ilpost.it/2016/03/08/festa-della-donna/', key: 'ilpost:2016/03/08/festa-della-donna', kind: 'article' },
  { rule: 'the home page', url: 'https://www.ilpost.it/', key: 'ilpost:', kind: 'other', title: 'Il Post' },
  { rule: 'a search is the home page', url: 'https://www.ilpost.it/?s=stellantis', key: 'ilpost:', kind: 'other' },
  { rule: 'a tag page', url: 'https://www.ilpost.it/tag/wikipedia/', key: 'ilpost:tag/wikipedia', kind: 'other', title: 'wikipedia' },
  { rule: 'a section listing', url: 'https://www.ilpost.it/libri/page/23', key: 'ilpost:libri/page/23', kind: 'other' },
  { rule: 'a date without a slug', url: 'https://www.ilpost.it/2026/01/02/', key: 'ilpost:2026/01/02', kind: 'other' },
  { rule: 'no month 13', url: 'https://www.ilpost.it/2026/13/02/legge-di-bilancio/', key: 'ilpost:2026/13/02/legge-di-bilancio', kind: 'other' },
  { rule: 'a look-alike host', url: 'https://ilpost.example/2026/01/02/legge-di-bilancio/', key: null },
];

const CUSTOM_ROWS: Row[] = [
  { rule: 'a page with an id', url: 'https://www.example.org/page.php?id=1', key: 'web:example.org/page.php?id=1', kind: 'article', opens: 'https://www.example.org/page.php?id=1' },
  { rule: 'another id is another page', url: 'https://example.org/page.php?id=2', key: 'web:example.org/page.php?id=2', kind: 'article' },
  { rule: 'tracking parameters and fragment dropped, the rest sorted', url: 'https://example.org/page.php?lang=it&id=1&utm_source=x&fbclid=abc#top', key: 'web:example.org/page.php?id=1&lang=it', kind: 'article', opens: 'https://example.org/page.php?lang=it&id=1' },
  { rule: 'the same parameters in another order', url: 'https://www.example.org/page.php?id=1&gclid=z&lang=it', key: 'web:example.org/page.php?id=1&lang=it', kind: 'article' },
  { rule: 'tracking parameters in any case', url: 'https://example.org/page.php?UTM_Source=x&id=1', key: 'web:example.org/page.php?id=1', kind: 'article' },
  { rule: 'a subdomain keeps its host', url: 'https://blog.example.org/post', key: 'web:blog.example.org/post', kind: 'article' },
  { rule: 'the home page', url: 'https://example.org/', key: 'web:example.org/', kind: 'other' },
  { rule: 'the home page without a slash', url: 'https://www.example.org', key: 'web:example.org/', kind: 'other' },
  { rule: 'escapes in either case', url: 'https://example.org/caf%c3%a9', key: 'web:example.org/caf%C3%A9', kind: 'article', title: 'example.org/café' },
  { rule: 'a raw non-ASCII path', url: 'https://example.org/café', key: 'web:example.org/caf%C3%A9', kind: 'article' },
  { rule: 'a registered port', url: 'http://localhost:8080/a?b=1', key: 'web:localhost:8080/a?b=1', kind: 'article', opens: 'http://localhost:8080/a?b=1' },
  { rule: 'another port is another site', url: 'http://localhost:3000/a', key: null },
  { rule: 'a host that only ends like a site', url: 'https://notexample.org/x', key: null },
];

const ELSEWHERE: Row[] = [
  { rule: 'a browser page', url: 'chrome://history/', key: null },
  { rule: 'a blank page', url: 'about:blank', key: null },
  { rule: 'a file', url: 'file:///C:/wiki/Roma', key: null },
  { rule: 'a script', url: 'javascript:alert(1)', key: null },
  { rule: 'view-source', url: 'view-source:https://it.wikipedia.org/wiki/Roma', key: null },
  { rule: 'no scheme', url: 'it.wikipedia.org/wiki/Roma', key: null },
  { rule: 'not a URL', url: 'not a url', key: null },
  { rule: 'empty', url: '', key: null },
];

const ROWS: Row[] = [...WIKIPEDIA, ...TRECCANI, ...ILPOST, ...CUSTOM_ROWS, ...ELSEWHERE];

function check(row: Row): void {
  const page = identifyPage(row.url, CUSTOM);
  if (row.key === null) {
    expect(page).toBeNull();
    return;
  }
  expect(page?.key).toBe(row.key);
  expect(page?.kind).toBe(row.kind);
  if (row.lang !== undefined) expect(page?.lang).toBe(row.lang);
  if (row.title !== undefined) expect(page?.title).toBe(row.title);
  if (row.opens !== undefined) expect(page?.url).toBe(row.opens);
}

describe('identifyPage', () => {
  it('is checked against at least 60 URLs', () => {
    expect(ROWS.length).toBeGreaterThanOrEqual(60);
  });

  describe('Wikipedia: wiki:<lang>:<Title>', () => {
    it.each(WIKIPEDIA)('$rule: $url', check);
  });
  describe('Treccani: treccani:<section>/<slug>', () => {
    it.each(TRECCANI)('$rule: $url', check);
  });
  describe('Il Post: ilpost:<yyyy>/<mm>/<dd>/<slug>', () => {
    it.each(ILPOST)('$rule: $url', check);
  });
  describe('custom sites: web:<host>/<path>?<query>', () => {
    it.each(CUSTOM_ROWS)('$rule: $url', check);
  });
  describe('anything else', () => {
    it.each(ELSEWHERE)('$rule: $url', check);
  });

  it('keeps the language in the key: the Italian and the English "Roma" are two pages', () => {
    const it_ = identifyPage('https://it.wikipedia.org/wiki/Roma');
    const en = identifyPage('https://en.wikipedia.org/wiki/Roma');
    expect(it_?.key).not.toBe(en?.key);
    expect([it_?.lang, en?.lang]).toEqual(['it', 'en']);
  });

  it('gives one key to the mobile, index.php and #section forms of a page', () => {
    const forms = [
      'https://it.wikipedia.org/wiki/Roma',
      'https://it.m.wikipedia.org/wiki/Roma',
      'https://it.wikipedia.org/w/index.php?title=Roma',
      'https://it.m.wikipedia.org/w/index.php?title=Roma',
      'https://it.wikipedia.org/wiki/Roma#Storia',
      'https://it.m.wikipedia.org/wiki/Roma#Storia',
    ];
    expect(new Set(forms.map((url) => identifyPage(url)?.key))).toEqual(new Set(['wiki:it:Roma']));
  });

  it('keeps custom pages that differ by ?id= apart', () => {
    const one = identifyPage('https://example.org/page.php?id=1', CUSTOM);
    const two = identifyPage('https://example.org/page.php?id=2', CUSTOM);
    expect(one?.key).toBe('web:example.org/page.php?id=1');
    expect(two?.key).toBe('web:example.org/page.php?id=2');
  });

  it('gives every form of a key the same title', () => {
    const titles = new Map<string, Set<string>>();
    for (const row of ROWS) {
      const page = identifyPage(row.url, CUSTOM);
      if (page === null) continue;
      const seen = titles.get(page.key) ?? new Set<string>();
      seen.add(page.title);
      titles.set(page.key, seen);
    }
    const mixed = [...titles].filter(([, seen]) => seen.size > 1);
    expect(mixed).toEqual([]);
  });

  it('gives back a url that has the same key', () => {
    for (const row of ROWS) {
      const page = identifyPage(row.url, CUSTOM);
      if (page === null) continue;
      expect(identifyPage(page.url, CUSTOM)?.key, row.url).toBe(page.key);
    }
  });

  it('records nothing for a site the registry does not hold', () => {
    expect(identifyPage('https://example.org/page.php?id=1')).toBeNull();
    expect(identifyPage('https://example.org/page.php?id=1', [{ host: 'example.net' }])).toBeNull();
  });
});

describe('identifyPage never throws', () => {
  const ODD_INPUTS: unknown[] = [
    undefined, null, 0, 42n, true, Symbol('url'), {}, [], () => 'https://it.wikipedia.org/wiki/Roma',
    { toString: () => { throw new Error('no'); } },
    new URL('https://it.wikipedia.org/wiki/Roma'),
  ];

  it.each(ODD_INPUTS.map((input) => ({ input, name: typeof input })))('gives null for a $name', ({ input }) => {
    expect(identifyPage(input)).toBeNull();
  });

  it('survives a registry that is not one', () => {
    const throwing = { get host(): string { throw new Error('no'); } };
    const registries: unknown[] = [
      null, 'example.org', {}, [null, 42, {}, { host: 7 }, { host: '' }, { host: 'http://' }, throwing, { host: 'example.org' }],
    ];
    for (const registry of registries) {
      expect(() => identifyPage('https://example.org/a', registry as CustomSite[])).not.toThrow();
    }
    // The good entry after the bad ones is still read.
    expect(identifyPage('https://example.org/a', registries[3] as CustomSite[])?.key).toBe('web:example.org/a');
  });

  it('survives 20,000 generated addresses, and every page it gives has the same key at its url', () => {
    const SCHEMES = ['https://', 'http://', '', 'HTTPS://', 'chrome://', 'ftp://', 'https:', '//'];
    const HOSTS = ['it.wikipedia.org', 'it.m.wikipedia.org', 'en.wikipedia.org', 'www.treccani.it', 'treccani.it', 'www.ilpost.it',
      'example.org', 'www.example.org', 'localhost:8080', '[::1]', 'xn--', '%', '..', 'www.wikipedia.org', ''];
    const PIECES = ['/wiki/', '/w/index.php', '?title=', '?action=edit', '&action=view', '&veaction=edit', '?search=x', '%', '%E0', '%A4',
      '%zz', '%25', '%2F', '%23', '#', '_(', '(', ')', '..', '/', '//', '&', '=', '+', ' ', '_', ':', 'Discussione:', 'Special:',
      'ß', 'é', 'e\u0301', '\uD800', '\u0000', '\u3000', 'Roma', 'entropia', 'enciclopedia/', 'vocabolario/', 'magazine/', '.html',
      '2026/01/02/', 'tag/', 'utm_source=x', 'id=1', '?', '\\', '@', 'user:pass@'];
    let state = 0x9e3779b9;
    const next = (n: number): number => {
      // xorshift32: the same addresses on every run.
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return (state >>> 0) % n;
    };
    const pick = (list: string[]): string => list[next(list.length)] ?? '';
    const pages: PageIdentity[] = [];
    for (let i = 0; i < 20_000; i += 1) {
      let url = pick(SCHEMES) + pick(HOSTS);
      const count = next(10);
      for (let j = 0; j < count; j += 1) url += pick(PIECES);
      const page = identifyPage(url, CUSTOM);
      if (page === null) continue;
      expect(page.key).toMatch(/^(?:wiki:[a-z-]+:.|treccani:|ilpost:|web:)/);
      expect(['article', 'other']).toContain(page.kind);
      expect(identifyPage(page.url, CUSTOM)?.key, url).toBe(page.key);
      pages.push(page);
    }
    // The generator does reach every site, so the checks above are not vacuous.
    expect(new Set(pages.map((page) => page.site))).toEqual(new Set(['wikipedia', 'treccani', 'ilpost', 'custom']));
  });
});
