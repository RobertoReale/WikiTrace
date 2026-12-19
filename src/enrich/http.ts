// The only place where enrichment calls `fetch` (AGENT-RULES.md; PLAN.md section 2, invariants 8
// and 9). Requests go over HTTPS to an allow-list of hosts, with the headers BRIEF.md section 8
// asks for and nothing about the owner: no cookies, no referrer. How often a host is asked is the
// queue's business (src/background/queue.ts), from the spacing given here.

/** The project's public page, which Wikimedia asks clients to name. */
export const PROJECT_URL = 'https://github.com/RobertoReale/WikiTrace';

/** Wikimedia's `Api-User-Agent`: the project and its URL, nothing about the user. */
export const API_USER_AGENT = `WikiTrace/2 (${PROJECT_URL})`;

/** How long one request may take before it counts as failed. */
export const REQUEST_TIMEOUT = 8_000;

interface HostRule {
  /** The host itself, or a pattern for a family of hosts. */
  readonly matches: (host: string) => boolean;
  /** The manifest's host permission that covers it. */
  readonly permission: string;
  /** The least time between the end of one request to the host and the start of the next. */
  readonly spacing: number;
  /** Whether it is a Wikimedia host, which gets `Api-User-Agent`. */
  readonly wikimedia: boolean;
}

const WIKIMEDIA_SPACING = 1_000;
const NEWS_SPACING = 3_000;

/** A language edition of Wikipedia; the mobile hosts (`it.m.`) are not asked. */
const WIKIPEDIA = /^[a-z][a-z0-9-]*\.wikipedia\.org$/;

function only(host: string): (candidate: string) => boolean {
  return (candidate) => candidate === host;
}

/** Every host enrichment may ask (BRIEF.md section 14), and how gently. */
const HOSTS: readonly HostRule[] = [
  { matches: (host) => WIKIPEDIA.test(host), permission: 'https://*.wikipedia.org/*', spacing: WIKIMEDIA_SPACING, wikimedia: true },
  { matches: only('www.wikidata.org'), permission: 'https://www.wikidata.org/*', spacing: WIKIMEDIA_SPACING, wikimedia: true },
  { matches: only('api.wikimedia.org'), permission: 'https://api.wikimedia.org/*', spacing: WIKIMEDIA_SPACING, wikimedia: true },
  { matches: only('www.treccani.it'), permission: 'https://www.treccani.it/*', spacing: NEWS_SPACING, wikimedia: false },
  { matches: only('www.ilpost.it'), permission: 'https://www.ilpost.it/*', spacing: NEWS_SPACING, wikimedia: false },
];

/** The host permissions the manifest must grant for enrichment, one per rule. */
export const ENRICH_PERMISSIONS: readonly string[] = HOSTS.map((rule) => rule.permission);

function ruleOf(host: string): HostRule | undefined {
  return HOSTS.find((rule) => rule.matches(host));
}

/** Whether enrichment may ask `host`. */
export function isAllowedHost(host: string): boolean {
  return ruleOf(host) !== undefined;
}

/** The least time, in milliseconds, between the end of one request to `host` and the next. */
export function spacingOf(host: string): number {
  const rule = ruleOf(host);
  if (rule === undefined) throw new NotAllowedError(host);
  return rule.spacing;
}

/** A request to an address outside the allow-list: a mistake in a step, never sent. */
export class NotAllowedError extends Error {
  override readonly name = 'NotAllowedError';
  constructor(address: string) {
    super(`Enrichment may not ask ${address}`);
  }
}

/**
 * The URL, if enrichment may ask it: HTTPS, an allowed host, the default port, no user name.
 * Throws `NotAllowedError` otherwise.
 */
export function allowedUrl(address: string): URL {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new NotAllowedError(address);
  }
  if (url.protocol !== 'https:' || url.port !== '' || url.username !== '' || url.password !== '' || !isAllowedHost(url.hostname)) {
    throw new NotAllowedError(address);
  }
  return url;
}

export interface EnrichRequest {
  url: string;
  /** A JSON body makes it a POST. */
  json?: unknown;
}

export type HttpResult =
  /** A 2xx answer and its text. */
  | { kind: 'ok'; status: number; text: string }
  /** 429 or 503: the host asks to slow down, for `retryAfter` milliseconds if it says so. */
  | { kind: 'throttled'; status: number; retryAfter?: number }
  /** Anything else: another status, a redirect, a network error or a timeout. */
  | { kind: 'error'; status?: number; reason: string };

/** `fetch`'s shape, so that tests can answer in its place. */
export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

export interface SendOptions {
  /** Aborted: the request is cancelled and `send` rejects with the signal's reason. */
  signal?: AbortSignal;
  fetcher?: Fetcher;
  timeout?: number;
  now?: () => number;
}

const realFetch: Fetcher = (url, init) => fetch(url, init);

const REDIRECTED = 'The server sent the request elsewhere';

/**
 * `Retry-After` in milliseconds from `now`: a number of seconds or an HTTP date. Anything else,
 * or nothing, gives undefined.
 */
export function parseRetryAfter(value: string | null, now: number): number | undefined {
  if (value === null) return undefined;
  const text = value.trim();
  if (/^\d+$/.test(text)) return Number(text) * 1000;
  const date = Date.parse(text);
  // A bare number is not a date, even if `Date.parse` would take it.
  if (Number.isNaN(date) || !/[a-z]/i.test(text)) return undefined;
  return Math.max(0, date - now);
}

function headersFor(rule: HostRule, request: EnrichRequest): Record<string, string> {
  const headers: Record<string, string> = {};
  if (rule.wikimedia) headers['Api-User-Agent'] = API_USER_AGENT;
  if (request.json !== undefined) headers['Content-Type'] = 'application/json';
  return headers;
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && (error.name === 'AbortError' || error.name === 'TimeoutError');
}

/**
 * Sends one request. Never follows a redirect, which would be a second request to a host
 * without the queue's spacing, maybe to another host: a step asks for the address that answers.
 * Throws `NotAllowedError` for an address outside the allow-list, and the signal's reason when
 * `signal` is aborted; every other failure is a result.
 */
export async function send(request: EnrichRequest, options: SendOptions = {}): Promise<HttpResult> {
  const url = allowedUrl(request.url);
  const rule = ruleOf(url.hostname);
  if (rule === undefined) throw new NotAllowedError(request.url);
  const { signal, fetcher = realFetch, timeout = REQUEST_TIMEOUT, now = Date.now } = options;
  signal?.throwIfAborted();

  const timer = new AbortController();
  const timeoutId = setTimeout(() => {
    timer.abort(new DOMException('The request took too long', 'TimeoutError'));
  }, timeout);
  const onAbort = (): void => {
    timer.abort(signal?.reason);
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const response = await fetcher(url.href, {
      method: request.json === undefined ? 'GET' : 'POST',
      headers: headersFor(rule, request),
      body: request.json === undefined ? null : JSON.stringify(request.json),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'manual',
      signal: timer.signal,
    });
    // In a browser a redirect not followed is an opaque answer with status 0.
    if (response.type === 'opaqueredirect') return { kind: 'error', reason: REDIRECTED };
    if (response.status >= 300 && response.status < 400) return { kind: 'error', status: response.status, reason: REDIRECTED };
    if (response.status === 429 || response.status === 503) {
      const retryAfter = parseRetryAfter(response.headers.get('Retry-After'), now());
      return retryAfter === undefined ? { kind: 'throttled', status: response.status } : { kind: 'throttled', status: response.status, retryAfter };
    }
    if (response.status < 200 || response.status >= 300) {
      return { kind: 'error', status: response.status, reason: `HTTP ${String(response.status)}` };
    }
    return { kind: 'ok', status: response.status, text: await response.text() };
  } catch (error) {
    if (signal?.aborted === true) throw signal.reason;
    if (isAbort(error)) return { kind: 'error', reason: 'The request took too long' };
    return { kind: 'error', reason: `The request failed: ${error instanceof Error ? error.message : String(error)}` };
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener('abort', onAbort);
  }
}
