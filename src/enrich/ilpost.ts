// `ilpost` (BRIEF.md sections 3 and 8): what an Il Post article says about itself in its
// `__NEXT_DATA__`, `props.pageProps.data.data`: the main category (`main.data.main_category`)
// and the tags (`taxonomy_info.data[]`, the entries whose `taxonomy` is `post_tag`). The
// headline comes from the page's head (`og:title`, or else `<title>`): the data measured in
// BRIEF.md section 3 has none. Every field may be missing; a page without `data.data` at all is
// not in the structure this reader knows.

import type { Page } from '../core/types';
import { at, cleanText, isRecord, records, squeeze, unique, type PageSource } from './nextdata';
import { sitePageStep, type SiteReading } from './site-page';

/** Raised when the reader learns more from the same pages, so that every article is read again. */
export const ILPOST_VERSION = 1;

export const ILPOST_HOST = 'www.ilpost.it';

/** The headline without the site's name after it, as a head title may carry it. */
function withoutSiteName(title: string | undefined): string | undefined {
  // Already decoded: decoding again would turn a written `&lt;` into `<`.
  return squeeze(title?.replace(/\s*[-|–—]\s*Il Post\s*$/iu, ''));
}

/** What an article's page says, or undefined when it has no `props.pageProps.data.data`. */
export function readIlPost(source: PageSource): SiteReading | undefined {
  const data = at(source.data, 'props', 'pageProps', 'data', 'data');
  if (!isRecord(data)) return undefined;
  const taxonomy = records(at(data, 'taxonomy_info', 'data'));
  const named = (kind: string): (string | undefined)[] => taxonomy.filter((entry) => entry['taxonomy'] === kind).map((entry) => cleanText(entry['name']));
  const main = cleanText(at(data, 'main', 'data', 'main_category'));
  // Without a main category, the categories the article is filed under stand in for it.
  const categories = main === undefined ? unique(named('category')) : [main];
  const reading: SiteReading = { categories, tags: unique(named('post_tag')) };
  const title = withoutSiteName(source.title);
  if (title !== undefined) reading.title = title;
  return reading;
}

export const ilPost = sitePageStep({
  step: 'ilpost',
  site: 'ilpost',
  host: ILPOST_HOST,
  version: ILPOST_VERSION,
  applies: (page: Page) => page.kind === 'article',
  read: readIlPost,
});
