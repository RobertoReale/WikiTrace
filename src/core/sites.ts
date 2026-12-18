// The site registry (BRIEF.md section 6): the three sites tracked by default, and the sites the
// owner adds. Pure functions that never throw, whatever they are given: hosts come from the
// browser, from imported files and from the owner's typing.

import type { SiteId } from './types';

/** One of the three sites tracked by default. */
export type DefaultSiteId = Exclude<SiteId, 'custom'>;

export interface DefaultSite {
  id: DefaultSiteId;
  /** As the interface shows it. */
  name: string;
}

export const DEFAULT_SITES: readonly DefaultSite[] = [
  { id: 'wikipedia', name: 'Wikipedia' },
  { id: 'treccani', name: 'Treccani' },
  { id: 'ilpost', name: 'Il Post' },
];

/** A site the owner added: every page of `host` and of its subdomains is recorded. */
export interface CustomSite {
  /** Normalised by `customSiteHost`: `example.org`, never `www.example.org` or a URL. */
  host: string;
}

/** Which site a host belongs to. A Wikipedia host also says which language it serves. */
export type SiteMatch =
  | { site: 'wikipedia'; lang: string }
  | { site: 'treccani' }
  | { site: 'ilpost' }
  /** `host` is the registered custom site, which may be a parent of the host matched. */
  | { site: 'custom'; host: string };

// A Wikipedia language code: `it`, `en`, `simple`, `zh-yue`, `be-tarask`, `zh-min-nan`. Three
// letters at most before the first hyphen, which leaves out `test`, `meta` and the like.
const WIKI_LANG = /^(?:[a-z]{2,3}(?:-[a-z0-9]{1,12}){0,3}|simple)$/;
const WIKI_NOT_LANG = new Set(['www', 'api']);
const TRECCANI_HOSTS = new Set(['treccani.it', 'www.treccani.it']);
const ILPOST_HOSTS = new Set(['ilpost.it', 'www.ilpost.it']);

/**
 * The language a Wikipedia host serves, or null when it is not a Wikipedia edition.
 * `it.wikipedia.org` and its mobile form `it.m.wikipedia.org` both give `it`; the portal
 * `www.wikipedia.org` gives null.
 */
export function wikipediaLang(hostname: unknown): string | null {
  if (typeof hostname !== 'string') return null;
  const host = bareHostname(hostname);
  if (host?.endsWith('.wikipedia.org') !== true) return null;
  const labels = host.slice(0, -'.wikipedia.org'.length).split('.');
  if (labels.length === 2 && labels[1] !== 'm') return null;
  if (labels.length > 2) return null;
  const lang = labels[0] ?? '';
  return WIKI_LANG.test(lang) && !WIKI_NOT_LANG.has(lang) ? lang : null;
}

/**
 * Normalises what the owner gives as a custom site, a host or a whole URL, to the host the
 * registry stores: lower-case, punycode, without `www.`, a trailing dot or a default port.
 * Null when it names no host, or a host that belongs to a default site.
 */
export function customSiteHost(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const text = input.trim();
  if (text === '' || text.length > 2048) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const hostname = bareHostname(url.hostname);
  if (hostname === null || ownedByDefaultSite(hostname)) return null;
  const host = withoutWww(hostname);
  return url.port === '' ? host : `${host}:${url.port}`;
}

/**
 * The site a host belongs to, or null. The default sites come first: a custom site cannot take
 * over a Wikipedia, Treccani or Il Post host. `hostname` is a URL's `host` (a port included).
 */
export function matchSite(hostname: unknown, custom: readonly CustomSite[] = []): SiteMatch | null {
  if (typeof hostname !== 'string') return null;
  const [name, port] = splitPort(hostname.toLowerCase());
  const host = bareHostname(name);
  if (host === null) return null;

  const lang = wikipediaLang(host);
  if (lang !== null) return { site: 'wikipedia', lang };
  if (TRECCANI_HOSTS.has(host)) return { site: 'treccani' };
  if (ILPOST_HOSTS.has(host)) return { site: 'ilpost' };
  if (ownedByDefaultSite(host)) return null;

  const visited = withoutWww(host);
  for (const site of customSites(custom)) {
    const [siteName, sitePort] = splitPort(site);
    if (sitePort !== port) continue;
    if (visited === siteName || visited.endsWith(`.${siteName}`)) return { site: 'custom', host: site };
  }
  return null;
}

// Hosts the default sites answer for, which a custom site never matches: every
// `*.wikipedia.org`, editions or not, and the two hosts of Treccani and of Il Post.
function ownedByDefaultSite(host: string): boolean {
  return host === 'wikipedia.org' || host.endsWith('.wikipedia.org') || TRECCANI_HOSTS.has(host) || ILPOST_HOSTS.has(host);
}

// The registry as stored, whatever it holds: entries that are not a `CustomSite` with a usable
// host are skipped, so one bad entry in an imported file does not stop the others.
function customSites(custom: unknown): string[] {
  const hosts: string[] = [];
  try {
    if (!Array.isArray(custom)) return hosts;
    for (const entry of custom as unknown[]) {
      try {
        if (typeof entry !== 'object' || entry === null) continue;
        const host = customSiteHost((entry as { host?: unknown }).host);
        if (host !== null) hosts.push(host);
      } catch {
        // An entry that throws when read (a getter) is skipped like any other bad entry.
      }
    }
  } catch {
    // A registry that throws when iterated (a proxy) gives the hosts read so far.
  }
  return hosts;
}

function splitPort(host: string): [string, string | undefined] {
  // An IPv6 literal (`[::1]:8080`) has colons of its own.
  const match = /^(\[[^\]]*\]|[^:]*)(?::(\d*))?$/.exec(host);
  if (match === null) return [host, undefined];
  const port = match[2];
  return [match[1] ?? '', port === undefined || port === '' ? undefined : port];
}

function bareHostname(hostname: string): string | null {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return host === '' ? null : host;
}

function withoutWww(host: string): string {
  return host.startsWith('www.') && host.length > 4 ? host.slice(4) : host;
}
