// api.wikimedia.org: the per-page topic model of BRIEF.md section 3,
// POST /service/lw/inference/v1/models/outlink-topic-model:predict with {"page_title", "lang"}.
// It knows every fixture article: their own topics, or `modelTopics` for those without any.

import { modelTopics, wikis, type Lang } from './corpus';
import { UnknownRequest, json, type Site } from './site';

const PATH = '/service/lw/inference/v1/models/outlink-topic-model:predict';
const FIELDS = new Set(['page_title', 'lang', 'threshold']);
const DEFAULT_THRESHOLD = 0.5;

function isLang(value: unknown): value is Lang {
  return typeof value === 'string' && Object.hasOwn(wikis, value);
}

export const liftWingSite: Site = (request) => {
  if (request.url.pathname !== PATH || request.url.search !== '') {
    throw new UnknownRequest('no such endpoint on the fixture site');
  }
  if (request.method !== 'POST') throw new UnknownRequest('the model answers only POST');
  let body: unknown;
  try {
    body = JSON.parse(request.body);
  } catch {
    throw new UnknownRequest('the body is not JSON');
  }
  if (typeof body !== 'object' || body === null) throw new UnknownRequest('the body is not a JSON object');
  const fields = body as Record<string, unknown>;
  for (const name of Object.keys(fields)) {
    if (!FIELDS.has(name)) throw new UnknownRequest(`field "${name}" is not in the fixture`);
  }
  const title = fields['page_title'];
  const lang = fields['lang'];
  const threshold = fields['threshold'] ?? DEFAULT_THRESHOLD;
  if (typeof title !== 'string' || !isLang(lang) || typeof threshold !== 'number') {
    throw new UnknownRequest('page_title, lang and threshold do not have the expected types');
  }
  const article = wikis[lang].articles.find((candidate) => candidate.title === title.replaceAll('_', ' '));
  if (article === undefined) throw new UnknownRequest(`no article "${title}" in the fixture`);
  const own = Object.entries(article.topics).map(([topic, score]) => ({ topic, score: score / 1000 }));
  const results = (own.length > 0 ? own : modelTopics[`${lang}:${article.title}`] ?? [])
    .filter(({ score }) => score >= threshold)
    .sort((a, b) => b.score - a.score);
  const url = `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(article.title.replaceAll(' ', '_'))}`;
  return json({ prediction: { article: url, results } });
};
