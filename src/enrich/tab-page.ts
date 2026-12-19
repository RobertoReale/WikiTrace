// What the service worker and a tab's reader (`tab-reader.ts`) say to each other. A module of
// its own, without imports, so that the content script carries nothing else.

/** The message the service worker sends a tab's reader. */
export const READ_PAGE = 'wikitrace/read-page';

/** The patterns of the hosts the reader runs on, as the manifest's `content_scripts` lists them. */
export const READER_MATCHES: readonly string[] = ['https://www.treccani.it/*', 'https://www.ilpost.it/*'];

/** What a tab's reader answers. */
export interface TabPage {
  /** The tab's address when it answered, which may differ from the one its data was made for. */
  url: string;
  /** The text of `<script id="__NEXT_DATA__">`; null when the page has none. */
  nextData: string | null;
  /** `og:title`, or else the document's title, as the browser decoded it. */
  title: string;
}

export function isReadPage(message: unknown): boolean {
  return typeof message === 'object' && message !== null && (message as { type?: unknown }).type === READ_PAGE;
}

export function isTabPage(value: unknown): value is TabPage {
  if (typeof value !== 'object' || value === null) return false;
  const page = value as Partial<Record<keyof TabPage, unknown>>;
  return typeof page.url === 'string' && (typeof page.nextData === 'string' || page.nextData === null) && typeof page.title === 'string';
}
