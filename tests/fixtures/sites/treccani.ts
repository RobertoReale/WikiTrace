// www.treccani.it: entry pages under /enciclopedia/<slug>/ whose `__NEXT_DATA__` has the
// structure of BRIEF.md section 3. As on the real site, a path without its final slash is
// redirected, and the letter case of the slug does not matter. An entry the fixture does not have,
// under /enciclopedia/ or /vocabolario/, is answered 404, as the real site answers an entry that
// does not exist: generated histories visit such entries, and enrichment asks for them.

import { treccaniEntries } from './corpus';
import { UnknownRequest, escapeHtml, html, nextData, notFound, redirect, type Site } from './site';

const ENTRY = /^\/(enciclopedia|vocabolario)\/([^/]+)(\/?)$/;

export const treccaniSite: Site = (request) => {
  const match = ENTRY.exec(request.url.pathname);
  if (match === null) throw new UnknownRequest('no such page on the fixture site');
  const [, section = '', segment = '', slash] = match;
  if (slash === '') return redirect(308, `/${section}/${segment}/${request.url.search}`);
  let slug: string;
  try {
    slug = decodeURIComponent(segment);
  } catch {
    throw new UnknownRequest('the slug is not valid percent-encoding');
  }
  const entry = section === 'enciclopedia' ? treccaniEntries.find((candidate) => candidate.slug.toLowerCase() === slug.toLowerCase()) : undefined;
  if (entry === undefined) return notFound();
  const { title, opera, type, categories, tags, content } = entry;
  const data = {
    props: { pageProps: { data: { title, opera, type, categories, tags, content } }, __N_SSP: true },
    page: '/enciclopedia/[slug]',
    query: { slug },
    buildId: 'bench',
    isFallback: false,
    gssp: true,
    scriptLoader: [],
  };
  return html(`<!DOCTYPE html>
<html lang="it">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)} - Treccani</title>
<link rel="icon" href="data:,">
<link rel="canonical" href="https://www.treccani.it/enciclopedia/${escapeHtml(entry.slug)}/">
</head>
<body>
<div id="__next"><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(opera)}</p><article>${content}</article></main></div>
${nextData(data)}
</body>
</html>
`);
};
