// www.ricettario.example: an invented recipe blog, a site of none of the three tracked by default,
// for "Track this site" and the custom-site switches (PLAN.md task 6.3). A few pages that link to
// one another; any other address is a request the fixture cannot answer.

import { UnknownRequest, escapeHtml, html, type Site } from './site';

export const RICETTARIO_HOST = 'www.ricettario.example';

const PAGES: Readonly<Record<string, { title: string; links: readonly string[] }>> = {
  '/': { title: 'Il ricettario', links: ['/pane/', '/focaccia/', '/grissini/'] },
  '/pane/': { title: 'Pane casereccio', links: ['/focaccia/', '/grissini/'] },
  '/focaccia/': { title: 'Focaccia alla genovese', links: ['/pane/', '/grissini/'] },
  '/grissini/': { title: 'Grissini torinesi', links: ['/pane/', '/focaccia/'] },
};

export const ricettarioSite: Site = (request) => {
  const page = PAGES[request.url.pathname];
  if (page === undefined || request.method !== 'GET') throw new UnknownRequest('no such page in the fixture');
  const links = page.links
    .map((path) => `<li><a href="${escapeHtml(path)}">${escapeHtml(PAGES[path]?.title ?? path)}</a></li>`)
    .join('\n');
  return html(`<!DOCTYPE html>
<html lang="it">
<head>
<meta charset="utf-8">
<title>${escapeHtml(page.title)} | Il ricettario</title>
<link rel="icon" href="data:,">
</head>
<body>
<h1>${escapeHtml(page.title)}</h1>
<ul class="ricette">
${links}
</ul>
</body>
</html>
`);
};
