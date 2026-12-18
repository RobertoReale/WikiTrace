// Live tracking's decisions (src/core/navigation.ts), in plain Node: what each navigation records
// and what the tab is left showing (BRIEF.md section 7.1).

import { describe, expect, it } from 'vitest';
import { identifyPage, type PageIdentity } from '../../src/core/keys';
import {
  howOfTransition,
  navigate,
  pageTitle,
  parsed,
  retitle,
  siteSwitch,
  trackedPage,
  type Navigation,
  type TabPage,
  type Tracking,
} from '../../src/core/navigation';
import { DEFAULT_SETTINGS, type Settings } from '../../src/core/settings';

const ENTROPIA = 'https://it.wikipedia.org/wiki/Entropia';
const CALORE = 'https://it.wikipedia.org/wiki/Calore';
const REDIRECT = 'https://it.wikipedia.org/wiki/Teoria_del_calore';
const TRECCANI = 'https://www.treccani.it/enciclopedia/entropia/';
const TRECCANI_CALORE = 'https://www.treccani.it/enciclopedia/calore/';
const T0 = Date.UTC(2026, 11, 18, 10);

function tracking(settings: Partial<Settings> = {}): Tracking {
  return { settings: { ...DEFAULT_SETTINGS, ...settings }, custom: [{ host: 'example.org' }] };
}

function identity(url: string): PageIdentity {
  const found = identifyPage(url, [{ host: 'example.org' }]);
  if (found === null) throw new Error(`${url} is no tracked page`);
  return found;
}

function nav(url: string, transition: string, extra: Partial<Navigation> = {}): Navigation {
  return { url, time: T0, transition, qualifiers: [], document: 'doc-1', sameDocument: false, ...extra };
}

/** The tab after a recorded visit to `url`. */
function shown(url: string, extra: Partial<TabPage> = {}): TabPage {
  return {
    url,
    key: identity(url).key,
    document: 'doc-0',
    loading: false,
    visit: { url, time: T0 - 60_000, how: 'typed', source: 'live' },
    ...extra,
  };
}

describe('howOfTransition', () => {
  it('maps links and forms to link, what the owner typed or chose in the address bar to typed, the rest to other', () => {
    expect(['link', 'form_submit'].map(howOfTransition)).toEqual(['link', 'link']);
    expect(['typed', 'generated', 'keyword', 'keyword_generated'].map(howOfTransition)).toEqual(['typed', 'typed', 'typed', 'typed']);
    expect(['auto_bookmark', 'start_page', 'auto_toplevel', 'reload', 'something new'].map(howOfTransition)).toEqual([
      'other',
      'other',
      'other',
      'other',
      'other',
    ]);
  });
});

describe('siteSwitch and trackedPage', () => {
  it('names a default site by its id and a custom site by its registered host', () => {
    expect(siteSwitch(identity(ENTROPIA), ENTROPIA)).toBe('wikipedia');
    expect(siteSwitch(identity(TRECCANI), TRECCANI)).toBe('treccani');
    const custom = 'https://blog.example.org/post';
    expect(siteSwitch(identity(custom), custom, [{ host: 'example.org' }])).toBe('example.org');
  });

  it('gives the page of a tracked site, and nothing for another site', () => {
    expect(trackedPage(ENTROPIA, tracking())?.key).toBe(identity(ENTROPIA).key);
    expect(trackedPage('https://www.example.com/', tracking())).toBeNull();
    expect(trackedPage(undefined, tracking())).toBeNull();
  });

  it('gives nothing while tracking is paused, or while the page’s site is', () => {
    expect(trackedPage(ENTROPIA, tracking({ paused: true }))).toBeNull();
    expect(trackedPage(ENTROPIA, tracking({ pausedSites: ['wikipedia'] }))).toBeNull();
    expect(trackedPage(TRECCANI, tracking({ pausedSites: ['wikipedia'] }))?.site).toBe('treccani');
    expect(trackedPage('https://blog.example.org/post', tracking({ pausedSites: ['example.org'] }))).toBeNull();
  });
});

describe('pageTitle', () => {
  it('removes the name each site writes after the title', () => {
    expect(pageTitle('Entropia - Wikipedia', identity(ENTROPIA), ENTROPIA)).toBe('Entropia');
    expect(pageTitle('Entropy – Wikipedia', identity(ENTROPIA), ENTROPIA)).toBe('Entropy');
    expect(pageTitle('Entropie — Wikipédia', identity(ENTROPIA), ENTROPIA)).toBe('Entropie');
    expect(pageTitle('Entropía - Wikipedia, la enciclopedia libre', identity(ENTROPIA), ENTROPIA)).toBe('Entropía');
    expect(pageTitle('entropia - Treccani', identity(TRECCANI), TRECCANI)).toBe('entropia');
    const article = 'https://www.ilpost.it/2026/03/14/fabbrica-di-biciclette-valmora/';
    expect(pageTitle('Chiude la fabbrica di biciclette di Valmora - Il Post', identity(article), article)).toBe(
      'Chiude la fabbrica di biciclette di Valmora',
    );
  });

  it('keeps a site’s name that is the title itself or inside it, and every title of a custom site', () => {
    expect(pageTitle('Wikipedia', identity(ENTROPIA), ENTROPIA)).toBe('Wikipedia');
    expect(pageTitle('Il Post - Wikipedia', identity(ENTROPIA), ENTROPIA)).toBe('Il Post');
    expect(pageTitle('Treccani-Wikipedia', identity(ENTROPIA), ENTROPIA)).toBe('Treccani-Wikipedia');
    const custom = 'https://blog.example.org/post';
    expect(pageTitle('A post - Wikipedia', identity(custom), custom)).toBe('A post - Wikipedia');
  });

  it('collapses whitespace, and gives none for a blank title or the address Chromium shows for a page without one', () => {
    expect(pageTitle('  Entropia \n - Wikipedia ', identity(ENTROPIA), ENTROPIA)).toBe('Entropia');
    expect(pageTitle('   ', identity(ENTROPIA), ENTROPIA)).toBeUndefined();
    expect(pageTitle('it.wikipedia.org/wiki/Entropia', identity(ENTROPIA), ENTROPIA)).toBeUndefined();
    expect(pageTitle('https://it.wikipedia.org/wiki/Entropia', identity(ENTROPIA), ENTROPIA)).toBeUndefined();
    expect(pageTitle('treccani.it/enciclopedia/entropia/', identity(TRECCANI), TRECCANI)).toBeUndefined();
  });
});

describe('navigate', () => {
  it('records a link followed in the same tab with the page the tab showed as its origin', () => {
    const step = navigate(shown(ENTROPIA), nav(CALORE, 'link'), tracking());
    expect(step.visit).toEqual({ url: CALORE, time: T0, how: 'link', source: 'live', fromUrl: ENTROPIA });
    expect(step.page).toEqual({ url: CALORE, key: identity(CALORE).key, document: 'doc-1', loading: true, visit: step.visit });
  });

  it('gives a form its origin too, but not an address typed or a bookmark', () => {
    expect(navigate(shown(ENTROPIA), nav(CALORE, 'form_submit'), tracking()).visit?.fromUrl).toBe(ENTROPIA);
    for (const transition of ['typed', 'auto_bookmark', 'generated']) {
      const { visit } = navigate(shown(ENTROPIA), nav(CALORE, transition), tracking());
      expect(visit).toBeDefined();
      expect(visit).not.toHaveProperty('fromUrl');
    }
  });

  it('records a link from a tab that shows nothing without an origin', () => {
    const { visit } = navigate(null, nav(CALORE, 'link'), tracking());
    expect(visit).toEqual({ url: CALORE, time: T0, how: 'link', source: 'live' });
  });

  it('gives a tab opened from a link its opener’s page as origin', () => {
    const { visit } = navigate(null, nav(CALORE, 'link'), tracking(), ENTROPIA);
    expect(visit).toEqual({ url: CALORE, time: T0, how: 'newtab', source: 'live', fromUrl: ENTROPIA });
  });

  it('records no visit on a reload and keeps the visit the tab came with', () => {
    const before = shown(CALORE);
    const step = navigate(before, nav(CALORE, 'reload', { document: 'doc-2' }), tracking());
    expect(step.visit).toBeUndefined();
    expect(step.page).toEqual({ ...before, document: 'doc-2', loading: false });
  });

  it('records no visit on a step back or forward, and moves the tab to the page it reached', () => {
    for (const sameDocument of [false, true]) {
      const step = navigate(shown(CALORE), nav(ENTROPIA, 'typed', { qualifiers: ['forward_back'], sameDocument }), tracking());
      expect(step.visit).toBeUndefined();
      // The next link followed comes from the page reached; that page records no visit of its own.
      expect(step.page).toEqual({ url: ENTROPIA, key: identity(ENTROPIA).key, document: 'doc-1', loading: false });
    }
  });

  it('records an in-page address change to another page as a visit from the page before', () => {
    const before = shown(TRECCANI, { document: 'doc-1' });
    const step = navigate(before, nav(TRECCANI_CALORE, 'link', { sameDocument: true }), tracking());
    expect(step.visit).toEqual({ url: TRECCANI_CALORE, time: T0, how: 'link', source: 'live', fromUrl: TRECCANI });
    expect(step.page?.loading).toBe(false);
  });

  it('ignores an in-page address change that keeps the page: a query, a section', () => {
    const before = shown(ENTROPIA, { document: 'doc-1' });
    for (const url of [`${ENTROPIA}#Storia`, `${ENTROPIA}?oldformat=true`]) {
      expect(navigate(before, nav(url, 'link', { sameDocument: true }), tracking())).toEqual({ page: before });
    }
  });

  it('records an address fixed by a script while its document loads as the same visit, at the new address', () => {
    // MediaWiki serves a redirect with its target's content, then puts the target's address in place.
    const loaded = navigate(shown(ENTROPIA), nav(REDIRECT, 'link'), tracking());
    const fixed = navigate(loaded.page, nav(CALORE, 'link', { sameDocument: true, time: T0 + 20 }), tracking());
    expect(fixed.visit).toEqual({ url: CALORE, time: T0, how: 'link', source: 'live', fromUrl: ENTROPIA });
    expect(fixed.page).toMatchObject({ url: CALORE, key: identity(CALORE).key, loading: true });
  });

  it('records an in-page change after the document was parsed, or in another document, as a new visit', () => {
    const loaded = navigate(shown(ENTROPIA), nav(REDIRECT, 'link'), tracking()).page;
    const after = navigate(parsed(loaded, 'doc-1'), nav(CALORE, 'link', { sameDocument: true, time: T0 + 5000 }), tracking());
    expect(after.visit).toEqual({ url: CALORE, time: T0 + 5000, how: 'link', source: 'live', fromUrl: REDIRECT });
    const other = navigate(loaded, nav(CALORE, 'link', { sameDocument: true, document: 'doc-9', time: T0 + 5000 }), tracking());
    expect(other.visit?.time).toBe(T0 + 5000);
  });

  it('leaves the tab showing nothing on a page of no tracked site, or while tracking or the site is paused', () => {
    expect(navigate(shown(ENTROPIA), nav('https://www.example.com/', 'link'), tracking())).toEqual({ page: null });
    expect(navigate(shown(ENTROPIA), nav(CALORE, 'link'), tracking({ paused: true }))).toEqual({ page: null });
    expect(navigate(shown(ENTROPIA), nav(TRECCANI, 'link'), tracking({ pausedSites: ['treccani'] }))).toEqual({ page: null });
    expect(navigate(shown(ENTROPIA), nav(CALORE, 'reload'), tracking({ paused: true }))).toEqual({ page: null });
  });
});

describe('parsed', () => {
  it('ends the loading of the visit’s own document only', () => {
    const loading = shown(ENTROPIA, { document: 'doc-1', loading: true });
    expect(parsed(loading, 'doc-1')).toEqual({ ...loading, loading: false });
    expect(parsed(loading, 'doc-2')).toBeNull();
    expect(parsed(shown(ENTROPIA), 'doc-0')).toBeNull();
    expect(parsed(null, 'doc-1')).toBeNull();
  });
});

describe('retitle', () => {
  it('records the title on the visit of the page the tab shows', () => {
    const before = shown(ENTROPIA);
    const step = retitle(before, ENTROPIA, 'Entropia - Wikipedia', tracking());
    expect(step?.visit).toEqual({ ...before.visit, title: 'Entropia' });
    expect(step?.page).toEqual({ ...before, visit: step?.visit });
  });

  it('records nothing for another page, the same title again, no title, no visit, or while paused', () => {
    const before = shown(ENTROPIA);
    expect(retitle(before, CALORE, 'Calore - Wikipedia', tracking())).toBeNull();
    expect(retitle(before, undefined, 'Entropia - Wikipedia', tracking())).toBeNull();
    const titled = retitle(before, ENTROPIA, 'Entropia - Wikipedia', tracking())?.page ?? null;
    expect(retitle(titled, ENTROPIA, 'Entropia', tracking())).toBeNull();
    expect(retitle(before, ENTROPIA, 'it.wikipedia.org/wiki/Entropia', tracking())).toBeNull();
    const unrecorded = { ...before };
    delete unrecorded.visit;
    expect(retitle(unrecorded, ENTROPIA, 'Entropia - Wikipedia', tracking())).toBeNull();
    expect(retitle(before, ENTROPIA, 'Entropia - Wikipedia', tracking({ paused: true }))).toBeNull();
  });
});
