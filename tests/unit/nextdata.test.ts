// Reading a Next.js page as text (src/enrich/nextdata.ts): its `__NEXT_DATA__`, its head title
// and the route its data was made for, on invented pages written as Next.js writes them.

import { describe, expect, it } from 'vitest';
import { decodeEntities, nextDataPath, nextDataText, pageSource, scanTags } from '../../src/enrich/nextdata';
import { escapeHtml, nextData } from '../fixtures/sites/site';
import { treccaniSite } from '../fixtures/sites/treccani';

function treccaniPage(path: string): string {
  const answer = treccaniSite({ method: 'GET', host: 'www.treccani.it', url: new URL(path, 'https://www.treccani.it'), headers: {}, body: '' });
  return answer.body ?? '';
}

function page(head: string, body: string): string {
  return `<!DOCTYPE html><html lang="it"><head><meta charset="utf-8">${head}</head><body>${body}</body></html>`;
}

const DATA = { props: { pageProps: { data: { title: 'vero' } } }, page: '/enciclopedia/[slug]', query: { slug: 'vero' } };

describe('__NEXT_DATA__', () => {
  it('is read from a page of the real structure', () => {
    const source = pageSource(treccaniPage('/enciclopedia/entropia/'));
    expect(source.data).toMatchObject({ props: { pageProps: { data: { title: 'entropia', opera: 'Enciclopedia on line' } } } });
    expect(source.title).toBe('entropia - Treccani');
  });

  it('keeps the markup Next.js escapes inside its JSON as text', () => {
    const data = { props: { pageProps: { data: { title: '</script><script>alert(1)</script>', content: '<p>a & b</p>' } } } };
    const source = pageSource(page('<title>x</title>', nextData(data)));
    expect(source.data).toEqual(data);
  });

  it('is found whatever the order, quotes and case of its attributes', () => {
    for (const tag of [
      `<script type="application/json" id="__NEXT_DATA__">`,
      `<script id='__NEXT_DATA__' type='application/json'>`,
      `<SCRIPT ID=__NEXT_DATA__ TYPE=application/json>`,
      `<script crossorigin id="__NEXT_DATA__" data-x="a > b">`,
    ]) {
      expect(pageSource(page('', `${tag}${JSON.stringify(DATA)}</script>`)).data).toEqual(DATA);
    }
  });

  it('is not taken from text that looks like it: a comment, another script, escaped text, a textarea', () => {
    const decoy = JSON.stringify({ props: { pageProps: { data: { title: 'falso' } } } });
    const body = [
      `<!-- a > b <script id="__NEXT_DATA__" type="application/json">${decoy}</script> -->`,
      `<script>var s = '<script id="__NEXT_DATA__" type="application/json">${decoy.replaceAll("'", '')}';</script>`,
      `<p>${escapeHtml(`<script id="__NEXT_DATA__">${decoy}</script>`)}</p>`,
      `<textarea><script id="__NEXT_DATA__">${decoy}</script></textarea>`,
      `<div data-note='<script id="__NEXT_DATA__">'>${escapeHtml(decoy)}</div>`,
      nextData(DATA),
    ].join('\n');
    expect(pageSource(page('<title>x</title>', body)).data).toEqual(DATA);
  });

  it('is absent from a page without it, and unreadable when it is not JSON', () => {
    expect(nextDataText(page('<title>x</title>', '<p>nothing</p>'))).toBeUndefined();
    expect(pageSource(page('<title>x</title>', '<p>nothing</p>')).data).toBeUndefined();
    expect(pageSource(page('', '<script id="__NEXT_DATA__">{"props": </script>')).data).toBeUndefined();
    // Cut off before its end tag: the rest of the page is its text, which is not JSON.
    expect(pageSource(`<script id="__NEXT_DATA__">${JSON.stringify(DATA)}<p>`).data).toBeUndefined();
  });

  it('reads tags past a `<` that opens none, and an unterminated comment ends the page', () => {
    const tags = [...scanTags('a < b <p class="x">1 <3 <!-- <i> --><b>2</b><!-- <em>')].map((tag) => tag.name);
    expect(tags).toEqual(['p', 'b']);
  });
});

describe('titles', () => {
  it('prefer og:title to <title>, decoded once', () => {
    expect(pageSource(page('<title>Il titolo - Il Post</title><meta property="og:title" content="Perch&eacute; d&#8217;estate &amp;lt;no&amp;gt;">', '')).title).toBe(
      'Perché d’estate &lt;no&gt;',
    );
    expect(pageSource(page('<title>  L&#39;Aquila &amp;\n dintorni </title>', '')).title).toBe("L'Aquila & dintorni");
  });

  it('keep text that looks like markup as text', () => {
    expect(pageSource(page('<title><b>grassetto</b> &lt;i&gt;</title>', '')).title).toBe('<b>grassetto</b> <i>');
  });

  it('are absent when blank', () => {
    expect(pageSource(page('<title> </title><meta property="og:title" content="">', '')).title).toBeUndefined();
  });
});

describe('decodeEntities', () => {
  it('decodes named, decimal and hexadecimal references once', () => {
    expect(decodeEntities('&agrave; &Egrave; &#232; &#xE9; &#x1F600; &laquo;&raquo; &amp;amp; &nbsp;')).toBe(`à È è é \u{1F600} «» &amp; \u{a0}`);
  });

  it('keeps what names no character, and replaces what is not one', () => {
    expect(decodeEntities('AT&T &unknown; R&D &#0; &#xD800; &#1114112;')).toBe('AT&T &unknown; R&D \u{FFFD} \u{FFFD} \u{FFFD}');
    expect(decodeEntities('&constructor; &toString;')).toBe('&constructor; &toString;');
  });
});

describe('nextDataPath', () => {
  it('puts the route parameters into the route', () => {
    expect(nextDataPath({ page: '/enciclopedia/[slug]', query: { slug: 'entropia_(Enciclopedia-della-Scienza-e-della-Tecnica)' } })).toBe(
      '/enciclopedia/entropia_(Enciclopedia-della-Scienza-e-della-Tecnica)',
    );
    expect(nextDataPath({ page: '/[...slug]', query: { slug: ['2026', '03', '14', 'valmora'] } })).toBe('/2026/03/14/valmora');
    expect(nextDataPath({ page: '/blog/[[...slug]]', query: {} })).toBe('/blog');
    expect(nextDataPath({ page: '/chi-siamo', query: { utm_source: 'x' } })).toBe('/chi-siamo');
    expect(nextDataPath({ page: '/voce/[slug]', query: { slug: 'città e/o borgo' } })).toBe('/voce/citt%C3%A0%20e%2Fo%20borgo');
  });

  it('is undefined when the data cannot say whose it is', () => {
    expect(nextDataPath(undefined)).toBeUndefined();
    expect(nextDataPath({ page: '/enciclopedia/[slug]' })).toBeUndefined();
    expect(nextDataPath({ page: '/enciclopedia/[slug]', query: {} })).toBeUndefined();
    expect(nextDataPath({ page: '/enciclopedia/[slug]', query: { slug: ['a', 'b'] } })).toBeUndefined();
    expect(nextDataPath({ page: '/[...slug]', query: { slug: [] } })).toBeUndefined();
    expect(nextDataPath({ page: 'enciclopedia', query: {} })).toBeUndefined();
    expect(nextDataPath({ query: { slug: 'x' } })).toBeUndefined();
  });
});
