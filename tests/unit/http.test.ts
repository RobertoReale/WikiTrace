// src/enrich/http.ts with a fake `fetch`: the allow-list, the headers, what each answer becomes,
// and `Retry-After`.

import { describe, expect, it } from 'vitest';
import {
  API_USER_AGENT,
  allowedUrl,
  isAllowedHost,
  NotAllowedError,
  parseRetryAfter,
  send,
  spacingOf,
  type Fetcher,
} from '../../src/enrich/http';

interface Sent {
  url: string;
  init: RequestInit;
}

function fake(answer: (sent: Sent) => Response | Promise<Response>): { fetcher: Fetcher; sent: Sent[] } {
  const sent: Sent[] = [];
  return {
    sent,
    fetcher: (url, init) => {
      const request = { url, init };
      sent.push(request);
      return Promise.resolve(answer(request));
    },
  };
}

const API = 'https://it.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&titles=Entropia';

describe('the allow-list', () => {
  it('takes the language editions of Wikipedia, Wikidata, the Wikimedia API, Treccani and Il Post', () => {
    for (const host of ['it.wikipedia.org', 'en.wikipedia.org', 'zh-min-nan.wikipedia.org', 'www.wikidata.org', 'api.wikimedia.org', 'www.treccani.it', 'www.ilpost.it']) {
      expect(isAllowedHost(host), host).toBe(true);
    }
  });

  it('refuses every other host, including look-alikes and mobile hosts', () => {
    for (const host of ['wikipedia.org', 'it.m.wikipedia.org', 'evilwikipedia.org', 'it.wikipedia.org.example.com', 'treccani.it', 'ilpost.it', 'api.github.com', 'example.org']) {
      expect(isAllowedHost(host), host).toBe(false);
    }
  });

  it('accepts only HTTPS on the default port with no user name', () => {
    expect(allowedUrl(API).hostname).toBe('it.wikipedia.org');
    for (const address of ['http://it.wikipedia.org/wiki/Entropia', 'https://it.wikipedia.org:8443/wiki/Entropia', 'https://me@it.wikipedia.org/wiki/Entropia', 'not a url']) {
      expect(() => allowedUrl(address), address).toThrow(NotAllowedError);
    }
  });

  it('spaces Wikimedia by 1 s and Treccani and Il Post by 3 s', () => {
    expect(spacingOf('it.wikipedia.org')).toBe(1000);
    expect(spacingOf('www.wikidata.org')).toBe(1000);
    expect(spacingOf('api.wikimedia.org')).toBe(1000);
    expect(spacingOf('www.treccani.it')).toBe(3000);
    expect(spacingOf('www.ilpost.it')).toBe(3000);
    expect(() => spacingOf('example.org')).toThrow(NotAllowedError);
  });

  it('never sends a request outside it', async () => {
    const { fetcher, sent } = fake(() => new Response('{}'));
    await expect(send({ url: 'https://example.org/' }, { fetcher })).rejects.toThrow(NotAllowedError);
    expect(sent).toEqual([]);
  });
});

describe('send', () => {
  it('names the project to Wikimedia and sends no cookie, no referrer and nothing else about the owner', async () => {
    const { fetcher, sent } = fake(() => new Response('{"query":{}}'));
    expect(await send({ url: API }, { fetcher })).toEqual({ kind: 'ok', status: 200, text: '{"query":{}}' });
    const init = sent[0]?.init;
    expect(sent[0]?.url).toBe(API);
    expect(init?.method).toBe('GET');
    expect(init?.headers).toEqual({ 'Api-User-Agent': API_USER_AGENT });
    expect(API_USER_AGENT).toBe('WikiTrace/2 (https://github.com/RobertoReale/WikiTrace)');
    expect(init?.credentials).toBe('omit');
    expect(init?.referrerPolicy).toBe('no-referrer');
    expect(init?.redirect).toBe('manual');
  });

  it('gives Treccani and Il Post no Wikimedia header, and posts JSON when asked', async () => {
    const { fetcher, sent } = fake(() => new Response('<html></html>'));
    await send({ url: 'https://www.treccani.it/enciclopedia/entropia/' }, { fetcher });
    expect(sent[0]?.init.headers).toEqual({});
    const model = 'https://api.wikimedia.org/service/lw/inference/v1/models/outlink-topic-model:predict';
    await send({ url: model, json: { page_title: 'Entropia', lang: 'it' } }, { fetcher });
    expect(sent[1]?.init).toMatchObject({ method: 'POST', body: '{"page_title":"Entropia","lang":"it"}' });
    expect(sent[1]?.init.headers).toEqual({ 'Api-User-Agent': API_USER_AGENT, 'Content-Type': 'application/json' });
  });

  it('turns 429 and 503 into throttling, with Retry-After when the server gives it', async () => {
    const now = () => Date.UTC(2026, 11, 19, 12, 0, 0);
    const answers = [
      new Response('', { status: 429, headers: { 'Retry-After': '120' } }),
      new Response('', { status: 429 }),
      new Response('', { status: 503, headers: { 'Retry-After': 'Sat, 19 Dec 2026 12:05:00 GMT' } }),
    ];
    const { fetcher } = fake(() => answers.shift() ?? new Response(''));
    expect(await send({ url: API }, { fetcher, now })).toEqual({ kind: 'throttled', status: 429, retryAfter: 120_000 });
    expect(await send({ url: API }, { fetcher, now })).toEqual({ kind: 'throttled', status: 429 });
    expect(await send({ url: API }, { fetcher, now })).toEqual({ kind: 'throttled', status: 503, retryAfter: 300_000 });
  });

  it('reports another status, a redirect, a network error and a timeout as errors', async () => {
    const notFound = fake(() => new Response('', { status: 404 }));
    expect(await send({ url: API }, { fetcher: notFound.fetcher })).toEqual({ kind: 'error', status: 404, reason: 'HTTP 404' });
    const moved = fake(() => new Response('', { status: 301, headers: { Location: 'https://example.org/' } }));
    expect(await send({ url: API }, { fetcher: moved.fetcher })).toMatchObject({ kind: 'error', status: 301 });
    const down: Fetcher = () => Promise.reject(new TypeError('Failed to fetch'));
    expect(await send({ url: API }, { fetcher: down })).toEqual({ kind: 'error', reason: 'The request failed: Failed to fetch' });
    const slow: Fetcher = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => { reject(init.signal?.reason as Error); });
      });
    expect(await send({ url: API }, { fetcher: slow, timeout: 5 })).toEqual({ kind: 'error', reason: 'The request took too long' });
  });

  it('cancels the request at once when its signal is aborted, and throws the reason', async () => {
    let cancelled = false;
    const hanging: Fetcher = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          cancelled = true;
          reject(new DOMException('aborted', 'AbortError'));
        });
      });
    const controller = new AbortController();
    const sending = send({ url: API }, { fetcher: hanging, signal: controller.signal });
    const reason = new Error('lookups were turned off');
    controller.abort(reason);
    await expect(sending).rejects.toBe(reason);
    expect(cancelled).toBe(true);
    // Already aborted: nothing is sent.
    const { fetcher, sent } = fake(() => new Response(''));
    await expect(send({ url: API }, { fetcher, signal: controller.signal })).rejects.toBe(reason);
    expect(sent).toEqual([]);
  });
});

describe('parseRetryAfter', () => {
  const now = Date.UTC(2026, 11, 19, 12, 0, 0);
  it('reads seconds and HTTP dates, and nothing else', () => {
    expect(parseRetryAfter('0', now)).toBe(0);
    expect(parseRetryAfter(' 30 ', now)).toBe(30_000);
    expect(parseRetryAfter('Sat, 19 Dec 2026 12:01:00 GMT', now)).toBe(60_000);
    // A date already past means now.
    expect(parseRetryAfter('Sat, 19 Dec 2026 11:00:00 GMT', now)).toBe(0);
    for (const value of [null, '', 'soon', '-5', '1.5', '12:00']) expect(parseRetryAfter(value, now), String(value)).toBeUndefined();
  });
});
