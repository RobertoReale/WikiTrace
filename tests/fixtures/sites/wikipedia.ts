// it.wikipedia.org and en.wikipedia.org: article pages under /wiki/, and /w/api.php answering the
// `action=query` calls of BRIEF.md section 8 in the shape of the real API (`formatversion=2`),
// including `normalized`, `redirects`, missing titles and `continue`.

import { wikis, type Lang, type WikiArticle, type WikiRedirect } from './corpus';
import {
  UnknownRequest,
  escapeHtml,
  html,
  json,
  mediaWikiCors,
  onlyParameters,
  redirect,
  requestParameters,
  requireParameter,
  type FixtureRequest,
  type FixtureResponse,
  type Site,
} from './site';

type WikiPage =
  | { kind: 'article'; article: WikiArticle; links: string[] }
  | { kind: 'redirect'; redirect: WikiRedirect };

/** MediaWiki's title normalisation on these wikis: `_` is a space, the first letter upper case. */
export function normalizeTitle(raw: string): string | undefined {
  const title = raw.replaceAll('_', ' ').replace(/\s+/g, ' ').trim();
  if (title === '' || /[#<>[\]|{}]/.test(title)) return undefined;
  return title.charAt(0).toUpperCase() + title.slice(1);
}

/** The path segment of a title, as MediaWiki's `wfUrlencode` writes it. */
export function titlePath(title: string): string {
  return encodeURIComponent(title.replaceAll(' ', '_'))
    .replaceAll("'", '%27')
    .replace(/%(3B|40|24|2C|2F|3A)/g, (escaped) => decodeURIComponent(escaped));
}

const LINK = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;

function linkTargets(article: WikiArticle): string[] {
  const targets = new Set<string>();
  for (const paragraph of article.text) {
    for (const match of paragraph.matchAll(LINK)) {
      const target = normalizeTitle(match[1] ?? '');
      if (target !== undefined) targets.add(target);
    }
  }
  return [...targets].sort((a, b) => compare(a.replaceAll(' ', '_'), b.replaceAll(' ', '_')));
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

const LANGUAGE_NAMES: Record<Lang, { autonym: string; inItalian: string; inEnglish: string }> = {
  it: { autonym: 'Italiano', inItalian: 'italiano', inEnglish: 'Italian' },
  en: { autonym: 'English', inItalian: 'inglese', inEnglish: 'English' },
};

class Wiki {
  readonly pages = new Map<string, WikiPage>();
  /** Redirects into each title, by the redirect's page id. */
  readonly incoming = new Map<string, WikiRedirect[]>();

  constructor(readonly lang: Lang) {
    for (const article of wikis[lang].articles) {
      this.pages.set(article.title, { kind: 'article', article, links: linkTargets(article) });
    }
    for (const page of wikis[lang].redirects) {
      this.pages.set(page.title, { kind: 'redirect', redirect: page });
      const list = this.incoming.get(page.target) ?? [];
      list.push(page);
      list.sort((a, b) => a.pageid - b.pageid);
      this.incoming.set(page.target, list);
    }
  }

  article(title: string): WikiArticle | undefined {
    const page = this.pages.get(title);
    return page?.kind === 'article' ? page.article : undefined;
  }
}

const wikiByLang: Record<Lang, Wiki> = { it: new Wiki('it'), en: new Wiki('en') };

export function wikipediaSite(lang: Lang): Site {
  const wiki = wikiByLang[lang];
  return (request) => {
    const { pathname } = request.url;
    if (pathname.startsWith('/wiki/')) return articlePage(wiki, pathname.slice('/wiki/'.length));
    if (pathname === '/w/api.php') return api(wiki, request);
    throw new UnknownRequest('no such page on the fixture site');
  };
}

// ---- Article pages ----

function articlePage(wiki: Wiki, segment: string): FixtureResponse {
  let written: string;
  try {
    written = decodeURIComponent(segment);
  } catch {
    throw new UnknownRequest('the title is not valid percent-encoding');
  }
  const title = normalizeTitle(written);
  if (title === undefined) throw new UnknownRequest('not a valid title');
  // The real site sends a title written another way to its canonical URL.
  if (written.replaceAll('_', ' ') !== title) return redirect(301, `/wiki/${titlePath(title)}`);
  const page = wiki.pages.get(title);
  if (page === undefined) throw new UnknownRequest(`no article "${title}" in the fixture`);
  if (page.kind === 'article') return html(renderArticle(wiki, page.article));
  // A redirect is served with its target's content; a script then puts the target's URL in the
  // address bar, as MediaWiki does.
  const target = wiki.article(page.redirect.target);
  if (target === undefined) throw new UnknownRequest(`the redirect's target is not an article`);
  return html(renderArticle(wiki, target, page.redirect.title));
}

function renderLink(wiki: Wiki, written: string, label: string | undefined): string {
  const target = normalizeTitle(written) ?? written;
  const text = escapeHtml(label ?? written);
  const page = wiki.pages.get(target);
  if (page === undefined) {
    const missing = wiki.lang === 'it' ? 'la pagina non esiste' : 'page does not exist';
    const href = `/w/index.php?title=${titlePath(target)}&action=edit&redlink=1`;
    return `<a href="${escapeHtml(href)}" class="new" title="${escapeHtml(`${target} (${missing})`)}">${text}</a>`;
  }
  const kind = page.kind === 'redirect' ? ' class="mw-redirect"' : '';
  return `<a href="/wiki/${escapeHtml(titlePath(target))}"${kind} title="${escapeHtml(target)}">${text}</a>`;
}

function renderParagraph(wiki: Wiki, paragraph: string): string {
  let out = '';
  let last = 0;
  for (const match of paragraph.matchAll(LINK)) {
    out += escapeHtml(paragraph.slice(last, match.index));
    out += renderLink(wiki, match[1] ?? '', match[2]);
    last = match.index + match[0].length;
  }
  return `<p>${out}${escapeHtml(paragraph.slice(last))}</p>`;
}

function renderLanguageLinks(wiki: Wiki, article: WikiArticle): string {
  const items: string[] = [];
  for (const other of Object.values(wikiByLang)) {
    if (other === wiki || article.qid === undefined) continue;
    const twin = [...other.pages.values()].find(
      (page) => page.kind === 'article' && page.article.qid === article.qid,
    );
    if (twin?.kind !== 'article') continue;
    const name = LANGUAGE_NAMES[other.lang];
    const local = wiki.lang === 'it' ? name.inItalian : name.inEnglish;
    const href = `https://${other.lang}.wikipedia.org/wiki/${titlePath(twin.article.title)}`;
    items.push(
      `<li class="interlanguage-link interwiki-${other.lang} mw-list-item">` +
        `<a href="${escapeHtml(href)}" title="${escapeHtml(`${twin.article.title} – ${local}`)}" ` +
        `lang="${other.lang}" hreflang="${other.lang}" class="interlanguage-link-target">` +
        `<span>${name.autonym}</span></a></li>`,
    );
  }
  return items.join('');
}

function renderArticle(wiki: Wiki, article: WikiArticle, redirectedFrom?: string): string {
  const { lang } = wiki;
  const path = `/wiki/${titlePath(article.title)}`;
  const config: Record<string, unknown> = {
    wgPageName: article.title.replaceAll(' ', '_'),
    wgTitle: article.title,
    wgArticleId: article.pageid,
    wgNamespaceNumber: 0,
    wgIsRedirect: false,
    wgPageContentLanguage: lang,
  };
  if (article.qid !== undefined) config['wgWikibaseItemId'] = article.qid;
  let subtitle = '';
  if (redirectedFrom !== undefined) {
    config['wgRedirectedFrom'] = redirectedFrom.replaceAll(' ', '_');
    config['wgInternalRedirectTargetUrl'] = path;
    const from = wiki.lang === 'it' ? 'Reindirizzamento da' : 'Redirected from';
    const href = `/w/index.php?title=${titlePath(redirectedFrom)}&redirect=no`;
    subtitle =
      `<span class="mw-redirectedfrom">(${from} <a href="${escapeHtml(href)}" class="mw-redirect" ` +
      `title="${escapeHtml(redirectedFrom)}">${escapeHtml(redirectedFrom)}</a>)</span>`;
  }
  // `<` cannot appear in the JSON of a fixture title, but escape it as MediaWiki would.
  const rlconf = JSON.stringify(config).replaceAll('<', '\\u003c');
  return `<!DOCTYPE html>
<html class="client-nojs" lang="${lang}" dir="ltr">
<head>
<meta charset="UTF-8">
<title>${escapeHtml(article.title)} - Wikipedia</title>
<script>document.documentElement.className="client-js";RLCONF=${rlconf};</script>
<link rel="icon" href="data:,">
<link rel="canonical" href="https://${lang}.wikipedia.org${escapeHtml(path)}">
</head>
<body class="skin-vector mediawiki ltr ns-0 ns-subject action-view">
<main id="content" class="mw-body">
<h1 id="firstHeading" class="firstHeading mw-first-heading"><span class="mw-page-title-main">${escapeHtml(article.title)}</span></h1>
<div id="bodyContent" class="vector-body">
<div id="contentSub"><div id="mw-content-subtitle">${subtitle}</div></div>
<div id="mw-content-text" class="mw-body-content"><div class="mw-content-ltr mw-parser-output" lang="${lang}" dir="ltr">
${article.text.map((paragraph) => renderParagraph(wiki, paragraph)).join('\n')}
</div></div>
</div>
</main>
<nav id="p-lang" class="vector-menu"><ul class="vector-menu-content-list">${renderLanguageLinks(wiki, article)}</ul></nav>
<script>if (RLCONF.wgInternalRedirectTargetUrl) history.replaceState(null, '', RLCONF.wgInternalRedirectTargetUrl + location.hash);</script>
</body>
</html>
`;
}

// ---- api.php ----

const API_PARAMETERS = new Set([
  'action', 'format', 'formatversion', 'origin', 'maxlag', 'utf8',
  'titles', 'redirects', 'prop', 'continue',
  'cdincludes', 'ppprop',
  'pllimit', 'plnamespace', 'plcontinue',
  'rdlimit', 'rdnamespace', 'rdprop', 'rdcontinue',
]);
const PROPS = new Set(['cirrusdoc', 'pageprops', 'description', 'redirects', 'links']);
const CIRRUS_FIELDS = new Set(['title', 'namespace', 'weighted_tags']);
/** Every page with `cirrusdoc` also carries a warning like this one; the wording is invented. */
const CIRRUS_COMMENT = 'CirrusDoc is an internal debugging format and may change without notice.';
const MAX_TITLES = 50;
const MAX_LIMIT = 500;
const DEFAULT_LIMIT = 10;

function api(wiki: Wiki, request: FixtureRequest): FixtureResponse {
  const params = requestParameters(request);
  onlyParameters(params, API_PARAMETERS);
  requireParameter(params, 'action', 'query');
  requireParameter(params, 'format', 'json');
  requireParameter(params, 'formatversion', '2');
  const cors = mediaWikiCors(params);

  const titles = params.get('titles')?.split('|');
  if (titles === undefined) throw new UnknownRequest('the fixture answers only queries by titles');
  if (titles.length > MAX_TITLES) {
    throw new UnknownRequest(`${String(titles.length)} titles: the real API ignores all past ${String(MAX_TITLES)}`);
  }
  const props = list(params.get('prop'));
  for (const prop of props) {
    if (!PROPS.has(prop)) throw new UnknownRequest(`prop=${prop} is not in the fixture`);
  }
  // `continue` is "<generator>||<modules already complete>": those are skipped this time.
  const complete = new Set(list(params.get('continue')?.split('||')[1]));

  const normalized: { fromencoded: false; from: string; to: string }[] = [];
  const resolved: { from: string; to: string }[] = [];
  const missing: Record<string, unknown>[] = [];
  const invalid: Record<string, unknown>[] = [];
  const existing: { entry: Record<string, unknown>; page: WikiPage; pageid: number }[] = [];
  const seen = new Set<string>();
  for (const written of titles) {
    const title = normalizeTitle(written);
    if (title === undefined) {
      invalid.push({ title: written, invalidreason: 'The requested page title is invalid.', invalid: true });
      continue;
    }
    if (title !== written) normalized.push({ fromencoded: false, from: written, to: title });
    let final = title;
    let page = wiki.pages.get(title);
    if (params.has('redirects') && page?.kind === 'redirect') {
      resolved.push({ from: title, to: page.redirect.target });
      final = page.redirect.target;
      page = wiki.pages.get(final);
    }
    if (seen.has(final)) continue;
    seen.add(final);
    if (page === undefined) {
      missing.push({ ns: 0, title: final, missing: true });
      continue;
    }
    const pageid = page.kind === 'article' ? page.article.pageid : page.redirect.pageid;
    const entry: Record<string, unknown> = { pageid, ns: 0, title: final };
    if (page.kind === 'redirect') entry['redirect'] = true;
    existing.push({ entry, page, pageid });
  }
  // As on the real API: missing titles first, then invalid ones, then the pages in page-id
  // order, which is also the order continued modules walk them in.
  existing.sort((a, b) => a.pageid - b.pageid);
  const pages = [...missing, ...invalid, ...existing.map(({ entry }) => entry)];

  const run = (prop: string): boolean => props.includes(prop) && !complete.has(prop);
  for (const { entry, page } of existing) {
    if (page.kind !== 'article') {
      if (run('cirrusdoc')) Object.assign(entry, { cirrusdoc: [], cirrusdoc_comment: CIRRUS_COMMENT });
      continue;
    }
    const { article } = page;
    if (run('cirrusdoc')) {
      entry['cirrusdoc'] = [cirrusDoc(wiki.lang, article, params.get('cdincludes'))];
      entry['cirrusdoc_comment'] = CIRRUS_COMMENT;
    }
    if (run('pageprops')) {
      const pageprops = pageProps(article, params.get('ppprop'));
      if (Object.keys(pageprops).length > 0) entry['pageprops'] = pageprops;
    }
    if (run('description') && article.description !== undefined) {
      entry['description'] = article.description;
      entry['descriptionsource'] = 'central';
    }
  }

  const next: Record<string, string> = {};
  if (run('links')) {
    const namespaces = namespaceFilter(params.get('plnamespace'));
    const items = existing.flatMap(({ entry, page, pageid }) => {
      const targets = page.kind === 'article' ? page.links : [page.redirect.target];
      return namespaces.has(0)
        ? targets.map((title) => ({ entry, token: `${String(pageid)}|0|${title.replaceAll(' ', '_')}`, value: { ns: 0, title } }))
        : [];
    });
    const token = paginate(items, 'links', limit(params.get('pllimit')), params.get('plcontinue'));
    if (token !== undefined) next['plcontinue'] = token;
  }
  if (run('redirects')) {
    const namespaces = namespaceFilter(params.get('rdnamespace'));
    const fields = new Set(list(params.get('rdprop') ?? 'pageid|title'));
    for (const field of fields) {
      if (field !== 'pageid' && field !== 'title') throw new UnknownRequest(`rdprop=${field} is not in the fixture`);
    }
    const items = existing.flatMap(({ entry, page, pageid }) => {
      const into = page.kind === 'article' && namespaces.has(0) ? wiki.incoming.get(page.article.title) ?? [] : [];
      return into.map((source) => {
        const value: Record<string, unknown> = {};
        if (fields.has('pageid')) value['pageid'] = source.pageid;
        if (fields.has('title')) Object.assign(value, { ns: 0, title: source.title });
        return { entry, token: `${String(pageid)}|${String(source.pageid)}`, value };
      });
    });
    const token = paginate(items, 'redirects', limit(params.get('rdlimit')), params.get('rdcontinue'));
    if (token !== undefined) next['rdcontinue'] = token;
  }

  const query: Record<string, unknown> = {};
  if (normalized.length > 0) query['normalized'] = normalized;
  if (resolved.length > 0) query['redirects'] = resolved;
  query['pages'] = pages;
  const continuing = (prop: string): boolean =>
    (prop === 'links' && 'plcontinue' in next) || (prop === 'redirects' && 'rdcontinue' in next);
  const reply: Record<string, unknown> =
    Object.keys(next).length > 0
      ? { continue: { ...next, continue: `||${props.filter((prop) => !continuing(prop)).join('|')}` } }
      : { batchcomplete: true };
  reply['query'] = query;
  return json(reply, cors);
}

function list(value: string | null | undefined): string[] {
  return value === null || value === undefined || value === '' ? [] : value.split('|');
}

function limit(value: string | null): number {
  if (value === null) return DEFAULT_LIMIT;
  if (value === 'max') return MAX_LIMIT;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new UnknownRequest(`limit ${value} is not valid`);
  return Math.min(n, MAX_LIMIT);
}

function namespaceFilter(value: string | null): Set<number> {
  if (value === null) return new Set([0]);
  return new Set(value.split('|').map(Number));
}

/**
 * Puts at most `max` items, starting at the one named by `from`, into their pages' `key`
 * lists, and returns the token of the next item if some are left.
 */
function paginate(
  items: { entry: Record<string, unknown>; token: string; value: unknown }[],
  key: string,
  max: number,
  from: string | null,
): string | undefined {
  let start = 0;
  if (from !== null) {
    start = items.findIndex((item) => item.token === from);
    if (start < 0) throw new UnknownRequest(`continue token ${from} names no item`);
  }
  for (const { entry, value } of items.slice(start, start + max)) {
    const values = (entry[key] ??= []) as unknown[];
    values.push(value);
  }
  return items[start + max]?.token;
}

/**
 * One element of `cirrusdoc`, in the real layout: `id` is a string, `type` and `version` are
 * empty arrays, and `source` carries `title` even when `cdincludes` leaves it out. A page
 * without any tag has no `weighted_tags` at all, the case a parser is most likely to miss.
 */
function cirrusDoc(lang: Lang, article: WikiArticle, includes: string | null): Record<string, unknown> {
  const fields = includes === null ? [...CIRRUS_FIELDS] : includes.split('|');
  const source: Record<string, unknown> = {};
  for (const field of fields) {
    if (!CIRRUS_FIELDS.has(field)) throw new UnknownRequest(`cdincludes=${field} is not in the fixture`);
    if (field === 'title') source['title'] = article.title;
    if (field === 'namespace') source['namespace'] = 0;
    if (field === 'weighted_tags') {
      const tags = [
        ...Object.entries(article.topics).map(
          ([topic, score]) => `classification.prediction.articletopic/${topic}|${String(score)}`,
        ),
        ...(article.otherTags ?? []),
      ];
      if (tags.length > 0) source['weighted_tags'] = tags;
    }
  }
  source['title'] ??= article.title;
  return { index: `${lang}wiki_content_1700000001`, type: [], id: String(article.pageid), version: [], source };
}

/** Page props in name order, as the real API gives them. */
function pageProps(article: WikiArticle, only: string | null): Record<string, string> {
  const all: Record<string, string> = {};
  if (article.disambiguation === true) all['disambiguation'] = '';
  if (article.image !== undefined) all['page_image_free'] = article.image;
  if (article.qid !== undefined) all['wikibase_item'] = article.qid;
  if (only === null) return all;
  const wanted = new Set(only.split('|'));
  return Object.fromEntries(Object.entries(all).filter(([name]) => wanted.has(name)));
}
