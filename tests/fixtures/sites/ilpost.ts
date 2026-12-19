// www.ilpost.it: articles at /<yyyy>/<mm>/<dd>/<slug>/ whose `__NEXT_DATA__` has the structure
// of BRIEF.md section 3: `props.pageProps.data.data.main.data.main_category` and
// `props.pageProps.data.data.taxonomy_info.data[]`. An article address the fixture does not have
// is answered 404, as the real site answers one that does not exist: generated histories visit
// such articles, and enrichment asks for them.

import { ilPostArticles } from './corpus';
import { UnknownRequest, escapeHtml, html, nextData, notFound, type Site } from './site';

const ARTICLE = /^\/\d{4}\/\d{2}\/\d{2}\/[^/]+\/$/;

export const ilPostSite: Site = (request) => {
  const { pathname } = request.url;
  const article = ilPostArticles.find((candidate) => candidate.path === pathname);
  if (article === undefined && ARTICLE.test(pathname)) return notFound();
  if (article === undefined) throw new UnknownRequest('no such article in the fixture');
  const data = {
    props: {
      pageProps: {
        data: {
          data: {
            main: { data: { main_category: article.mainCategory } },
            taxonomy_info: { data: article.taxonomy },
          },
        },
      },
      __N_SSP: true,
    },
    page: '/[...slug]',
    query: { slug: pathname.split('/').filter(Boolean) },
    buildId: 'bench',
    isFallback: false,
    gssp: true,
    scriptLoader: [],
  };
  return html(`<!DOCTYPE html>
<html lang="it">
<head>
<meta charset="utf-8">
<title>${escapeHtml(article.title)} - Il Post</title>
<meta property="og:title" content="${escapeHtml(article.title)}">
<link rel="icon" href="data:,">
<link rel="canonical" href="https://www.ilpost.it${escapeHtml(pathname)}">
</head>
<body>
<div id="__next"><main><article><h1>${escapeHtml(article.title)}</h1>
${article.paragraphs.map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join('\n')}
</article></main></div>
${nextData(data)}
</body>
</html>
`);
};
