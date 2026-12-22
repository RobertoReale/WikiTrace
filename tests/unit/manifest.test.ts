import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { extensionIdFromKey, manifestFor } from '../../scripts/manifest.mjs';
import { SYNC_PERMISSIONS } from '../../src/background/sync';
import { ENRICH_PERMISSIONS } from '../../src/enrich/http';
import { READER_MATCHES } from '../../src/enrich/tab-page';

const root = resolve(import.meta.dirname, '../..');
const source = JSON.parse(readFileSync(join(root, 'src', 'manifest.json'), 'utf8')) as Record<
  string,
  unknown
>;

describe('manifestFor', () => {
  it('gives Chrome the fixed key and a service worker', () => {
    const chrome = manifestFor(source, 'chrome', '2.0.0');
    expect(typeof chrome['key']).toBe('string');
    expect(chrome['background']).toEqual({ service_worker: 'background.js' });
  });

  it('gives Firefox a background script and v1 add-on id, and no key', () => {
    const firefox = manifestFor(source, 'firefox', '2.0.0');
    expect(firefox).not.toHaveProperty('key');
    expect(firefox['background']).toEqual({ scripts: ['background.js'] });
    expect(firefox['browser_specific_settings']).toMatchObject({
      gecko: { id: 'wikitrace@robertoreale.dev' },
    });
  });

  it('keeps the common fields, sets the version and drops every $ block', () => {
    for (const browser of ['chrome', 'firefox'] as const) {
      const manifest = manifestFor(source, browser, '2.0.0');
      expect(manifest['manifest_version']).toBe(3);
      expect(manifest['version']).toBe('2.0.0');
      expect(Object.keys(manifest).filter((name) => name.startsWith('$'))).toEqual([]);
    }
  });

  it('asks only for the permissions live tracking, the history import and its top-up need, the hosts enrichment may ask, and GitHub for sync: each later task adds its own', () => {
    for (const browser of ['chrome', 'firefox'] as const) {
      const manifest = manifestFor(source, browser, '2.0.0');
      expect(manifest['permissions']).toEqual(['webNavigation', 'tabs', 'storage', 'unlimitedStorage', 'history', 'alarms']);
      // The same hosts as the allow-list of src/enrich/http.ts and sync's (BRIEF.md section 14), and no other.
      expect(manifest['host_permissions']).toEqual([...ENRICH_PERMISSIONS, ...SYNC_PERMISSIONS]);
      expect(SYNC_PERMISSIONS).toEqual(['https://api.github.com/*', 'https://gist.githubusercontent.com/*']);
      expect(ENRICH_PERMISSIONS).toEqual([
        'https://*.wikipedia.org/*',
        'https://www.wikidata.org/*',
        'https://api.wikimedia.org/*',
        'https://www.treccani.it/*',
        'https://www.ilpost.it/*',
      ]);
    }
  });

  it('runs the tab reader on Treccani and Il Post only, in the top frame, once the page is parsed', () => {
    for (const browser of ['chrome', 'firefox'] as const) {
      const manifest = manifestFor(source, browser, '2.0.0');
      expect(manifest['content_scripts']).toEqual([{ matches: [...READER_MATCHES], js: ['tab-reader.js'], run_at: 'document_end' }]);
      expect(READER_MATCHES).toEqual(['https://www.treccani.it/*', 'https://www.ilpost.it/*']);
      // Every host it reads is one enrichment may ask.
      for (const pattern of READER_MATCHES) expect(ENRICH_PERMISSIONS).toContain(pattern);
    }
  });

  it('refuses a browser the source manifest has no block for', () => {
    expect(() => manifestFor({ name: 'x' }, 'chrome', '2.0.0')).toThrow('"$chrome"');
  });
});

describe('extensionIdFromKey', () => {
  it('derives the extension id from the committed public key', () => {
    const { key } = manifestFor(source, 'chrome', '2.0.0');
    // The end-to-end test checks this against the id Chromium itself gives the extension.
    expect(extensionIdFromKey(key as string)).toBe('apokomdbmjofpghmkgeenkgcmffnfbgl');
  });
});
