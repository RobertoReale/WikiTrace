// What a fixture site is: a function from a request to a response, which throws
// `UnknownRequest` for anything it has no fixture for. The bench turns that into a failed test.

import type { IncomingHttpHeaders } from 'node:http';

export interface FixtureRequest {
  method: string;
  host: string;
  url: URL;
  headers: IncomingHttpHeaders;
  body: string;
}

export interface FixtureResponse {
  status: number;
  headers?: Record<string, string>;
  body?: string;
}

export type Site = (request: FixtureRequest) => FixtureResponse;

/** A request the fixture cannot answer as the real site would. */
export class UnknownRequest extends Error {
  override readonly name = 'UnknownRequest';
}

export function html(body: string, status = 200): FixtureResponse {
  return { status, headers: { 'Content-Type': 'text/html; charset=utf-8' }, body };
}

export function json(value: unknown, headers: Record<string, string> = {}): FixtureResponse {
  return {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
    body: JSON.stringify(value),
  };
}

/** The page a site answers for an address of the right form that names nothing it has. */
export function notFound(): FixtureResponse {
  return html('<!DOCTYPE html>\n<html lang="it"><head><meta charset="utf-8"><title>Pagina non trovata</title><link rel="icon" href="data:,"></head><body><h1>404</h1></body></html>\n', 404);
}

export function redirect(status: 301 | 308, location: string): FixtureResponse {
  return { status, headers: { Location: location } };
}

/** Escapes text for HTML content and double-quoted attributes. */
export function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/** `<script id="__NEXT_DATA__">` as Next.js writes it, with `<`, `>` and `&` escaped as Next.js does. */
export function nextData(value: unknown): string {
  const text = JSON.stringify(value)
    .replaceAll('&', '\\u0026')
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e');
  return `<script id="__NEXT_DATA__" type="application/json">${text}</script>`;
}

/** Rejects any request parameter not in `known`. */
export function onlyParameters(params: URLSearchParams, known: ReadonlySet<string>): void {
  for (const name of params.keys()) {
    if (!known.has(name)) throw new UnknownRequest(`parameter "${name}" is not in the fixture`);
  }
}

/** The request's query parameters, plus its form body for a POST. */
export function requestParameters(request: FixtureRequest): URLSearchParams {
  const params = new URLSearchParams(request.url.search);
  if (request.method === 'POST') {
    for (const [name, value] of new URLSearchParams(request.body)) params.append(name, value);
  } else if (request.method !== 'GET') {
    throw new UnknownRequest(`method ${request.method} is not in the fixture`);
  }
  return params;
}

/** MediaWiki answers `origin=*` with a CORS header, and nothing else without it. */
export function mediaWikiCors(params: URLSearchParams): Record<string, string> {
  const origin = params.get('origin');
  if (origin === null) return {};
  if (origin !== '*') throw new UnknownRequest('the fixture supports only origin=*');
  return { 'Access-Control-Allow-Origin': '*' };
}

/** Requires `name=value`, the only value the fixture answers. */
export function requireParameter(params: URLSearchParams, name: string, value: string): void {
  if (params.get(name) !== value) {
    throw new UnknownRequest(`the fixture answers only ${name}=${value}`);
  }
}
