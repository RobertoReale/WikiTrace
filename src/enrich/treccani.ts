// `treccani` (BRIEF.md sections 3 and 8): what a Treccani entry says about itself in its
// `__NEXT_DATA__`, `props.pageProps.data`: the headword (`title`), the work it belongs to
// (`opera`), its categories (`cat1_label` and `cat2_label`), its tags, and the entries its text
// (`content`, HTML) links to. Every field may be missing; a page without `data` at all is not
// in the structure this reader knows.
//
// Links between entries are stored like Wikipedia's (BRIEF.md section 5): as 53-bit hashes, here
// of the canonical key of the entry linked to, matched against the key's hash in the linked
// entry's `titleHashes`. The key folds letter case and the final slash, so every way of writing
// a link to one entry gives one hash.

import { keyHash, sortedHashes } from '../core/hash';
import { identifyPage } from '../core/keys';
import type { Page } from '../core/types';
import { at, cleanText, isRecord, records, scanTags, squeeze, unique, type PageSource } from './nextdata';
import { sitePageStep, type SiteReading } from './site-page';

/** Raised when the reader learns more from the same pages, so that every entry is read again. */
export const TRECCANI_VERSION = 1;

export const TRECCANI_HOST = 'www.treccani.it';

const BASE = `https://${TRECCANI_HOST}/`;

/** An entry of a work, not a magazine article, which is a page of another kind. */
export function isTreccaniEntry(key: string): boolean {
  return key.startsWith('treccani:') && !key.startsWith('treccani:magazine/');
}

/** The keys of the entries `content` links to, without the entry itself, in order. */
export function entryLinks(content: string, self: string): string[] {
  const keys: string[] = [];
  for (const tag of scanTags(content)) {
    if (tag.name !== 'a') continue;
    const href = tag.attributes.get('href');
    if (href === undefined) continue;
    let url: URL;
    try {
      url = new URL(href, BASE);
    } catch {
      continue;
    }
    const identity = identifyPage(url.href);
    if (identity?.site !== 'treccani' || identity.kind !== 'article' || !isTreccaniEntry(identity.key) || identity.key === self) continue;
    keys.push(identity.key);
  }
  return unique(keys);
}

/** The page's own title without the site's name after it, as a head title carries it. */
function withoutSiteName(title: string | undefined): string | undefined {
  // Already decoded: decoding again would turn a written `&lt;` into `<`.
  return squeeze(title?.replace(/\s*[-|–—]\s*Treccani\s*$/iu, ''));
}

/** What an entry's page says, or undefined when it has no `props.pageProps.data`. */
export function readTreccani(source: PageSource, key: string): SiteReading | undefined {
  const data = at(source.data, 'props', 'pageProps', 'data');
  if (!isRecord(data)) return undefined;
  const categories = unique(records(data['categories']).flatMap((category) => [cleanText(category['cat1_label']), cleanText(category['cat2_label'])]));
  const tags = unique(records(data['tags']).map((tag) => cleanText(tag['label'])));
  const content = data['content'];
  const links = typeof content === 'string' ? entryLinks(content, key) : [];
  const reading: SiteReading = {
    categories,
    tags,
    linkHashes: sortedHashes(links.map(keyHash)),
    titleHashes: sortedHashes([keyHash(key)]),
  };
  const title = cleanText(data['title']) ?? withoutSiteName(source.title);
  if (title !== undefined) reading.title = title;
  const work = cleanText(data['opera']);
  if (work !== undefined) reading.work = work;
  return reading;
}

export const treccani = sitePageStep({
  step: 'treccani',
  site: 'treccani',
  host: TRECCANI_HOST,
  version: TRECCANI_VERSION,
  applies: (page: Page) => page.kind === 'article' && isTreccaniEntry(page.key),
  read: readTreccani,
});
