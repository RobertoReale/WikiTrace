// www.wikidata.org: /w/api.php answering `action=wbgetentities&props=sitelinks`, the first step of
// BRIEF.md section 8's topic fallback. An item's sitelinks are the fixture articles with its id.

import { wikis, type Lang } from './corpus';
import {
  UnknownRequest,
  json,
  mediaWikiCors,
  onlyParameters,
  requestParameters,
  requireParameter,
  type Site,
} from './site';

const PARAMETERS = new Set(['action', 'format', 'formatversion', 'origin', 'maxlag', 'ids', 'props', 'sitefilter']);
const MAX_IDS = 50;

interface Sitelink {
  site: string;
  title: string;
  badges: string[];
}

function sitelinksOf(qid: string): Record<string, Sitelink> | undefined {
  const sitelinks: Record<string, Sitelink> = {};
  // In site-id order, as the real API gives them.
  const byLang = (Object.entries(wikis) as [Lang, (typeof wikis)[Lang]][]).sort(([a], [b]) => (a < b ? -1 : 1));
  for (const [lang, wiki] of byLang) {
    const article = wiki.articles.find((candidate) => candidate.qid === qid);
    if (article !== undefined) {
      sitelinks[`${lang}wiki`] = { site: `${lang}wiki`, title: article.title, badges: [] };
    }
  }
  return Object.keys(sitelinks).length > 0 ? sitelinks : undefined;
}

export const wikidataSite: Site = (request) => {
  if (request.url.pathname !== '/w/api.php') throw new UnknownRequest('no such page on the fixture site');
  const params = requestParameters(request);
  onlyParameters(params, PARAMETERS);
  requireParameter(params, 'action', 'wbgetentities');
  requireParameter(params, 'format', 'json');
  requireParameter(params, 'formatversion', '2');
  requireParameter(params, 'props', 'sitelinks');
  const cors = mediaWikiCors(params);

  const ids = params.get('ids')?.split('|') ?? [];
  if (ids.length === 0 || ids.length > MAX_IDS) {
    throw new UnknownRequest(`${String(ids.length)} ids: the real API takes 1 to ${String(MAX_IDS)}`);
  }
  const filter = params.get('sitefilter')?.split('|');
  const entities: Record<string, unknown> = {};
  for (const id of ids) {
    if (!/^Q[1-9][0-9]*$/.test(id)) throw new UnknownRequest(`${id} is not an item id`);
    const sitelinks = sitelinksOf(id);
    if (sitelinks === undefined) {
      entities[id] = { id, missing: '' };
      continue;
    }
    const kept = Object.fromEntries(
      Object.entries(sitelinks).filter(([site]) => filter === undefined || filter.includes(site)),
    );
    entities[id] = { type: 'item', id, sitelinks: kept };
  }
  return json({ entities, success: 1 }, cors);
};
