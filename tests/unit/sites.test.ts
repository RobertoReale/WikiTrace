// The site registry (BRIEF.md section 6, PLAN.md task 1.1): the three default sites come first,
// and the owner's sites are normalised the same way however they were typed.

import { describe, expect, it } from 'vitest';
import { DEFAULT_SITES, customSiteHost, matchSite, wikipediaLang } from '../../src/core/sites';

describe('the site registry', () => {
  it('has the three default sites', () => {
    expect(DEFAULT_SITES.map((site) => site.id)).toEqual(['wikipedia', 'treccani', 'ilpost']);
  });

  it.each([
    ['it.wikipedia.org', 'it'],
    ['it.m.wikipedia.org', 'it'],
    ['EN.Wikipedia.org.', 'en'],
    ['be-x-old.wikipedia.org', 'be-x-old'],
    ['zh-min-nan.m.wikipedia.org', 'zh-min-nan'],
    ['simple.wikipedia.org', 'simple'],
    ['www.wikipedia.org', null],
    ['m.wikipedia.org', null],
    ['wikipedia.org', null],
    ['test.wikipedia.org', null],
    ['it.x.wikipedia.org', null],
    ['it.wikipedia.org.example', null],
    ['it.wikiquote.org', null],
  ])('reads the language of %s as %s', (host, lang) => {
    expect(wikipediaLang(host)).toBe(lang);
  });

  it.each([
    ['example.org', 'example.org'],
    ['www.Example.ORG', 'example.org'],
    ['https://www.example.org/some/page?x=1', 'example.org'],
    ['  blog.example.org.  ', 'blog.example.org'],
    ['http://localhost:8080/', 'localhost:8080'],
    ['https://example.org:443/', 'example.org'],
    ['bücher.example', 'xn--bcher-kva.example'],
  ])('normalises the custom site %j to %j', (input, host) => {
    expect(customSiteHost(input)).toBe(host);
  });

  it.each([
    [''], ['   '], ['ftp://example.org'], ['https://'], ['it.wikipedia.org'], ['wikipedia.org'], ['www.treccani.it'],
    ['ilpost.it'], [42], [null], [{ host: 'example.org' }],
  ])('refuses %j as a custom site', (input) => {
    expect(customSiteHost(input)).toBeNull();
  });

  it('lets no custom site take a default site\'s host', () => {
    const custom = [{ host: 'wikipedia.org' }, { host: 'treccani.it' }, { host: 'ilpost.it' }];
    expect(matchSite('it.wikipedia.org', custom)).toEqual({ site: 'wikipedia', lang: 'it' });
    expect(matchSite('www.wikipedia.org', custom)).toBeNull();
    expect(matchSite('www.treccani.it', custom)).toEqual({ site: 'treccani' });
    expect(matchSite('www.ilpost.it', custom)).toEqual({ site: 'ilpost' });
    // A parent domain is a valid custom site, but not over the hosts Wikipedia answers for.
    expect(matchSite('www.wikipedia.org', [{ host: 'org' }])).toBeNull();
    expect(matchSite('example.org', [{ host: 'org' }])).toEqual({ site: 'custom', host: 'org' });
  });

  it('matches a custom site and its subdomains, on its port only', () => {
    const custom = [{ host: 'example.org' }, { host: 'localhost:8080' }];
    expect(matchSite('www.example.org', custom)).toEqual({ site: 'custom', host: 'example.org' });
    expect(matchSite('a.b.example.org', custom)).toEqual({ site: 'custom', host: 'example.org' });
    expect(matchSite('example.org:8443', custom)).toBeNull();
    expect(matchSite('notexample.org', custom)).toBeNull();
    expect(matchSite('localhost:8080', custom)).toEqual({ site: 'custom', host: 'localhost:8080' });
    expect(matchSite('localhost', custom)).toBeNull();
  });

  it('reads the registry as typed by the owner', () => {
    expect(matchSite('example.org', [{ host: 'https://WWW.example.org/' }])).toEqual({ site: 'custom', host: 'example.org' });
  });

  it('gives null, without throwing, for a host that is not a string', () => {
    for (const host of [undefined, null, 7, {}, []]) expect(matchSite(host)).toBeNull();
    for (const host of [undefined, null, 7, {}, []]) expect(wikipediaLang(host)).toBeNull();
  });
});
