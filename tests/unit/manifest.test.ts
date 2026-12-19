import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { extensionIdFromKey, manifestFor } from '../../scripts/manifest.mjs';
import { ENRICH_PERMISSIONS } from '../../src/enrich/http';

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

  it('asks only for the permissions live tracking, the history import and its top-up need, and the hosts enrichment may ask: each later task adds its own', () => {
    for (const browser of ['chrome', 'firefox'] as const) {
      const manifest = manifestFor(source, browser, '2.0.0');
      expect(manifest['permissions']).toEqual(['webNavigation', 'tabs', 'storage', 'unlimitedStorage', 'history', 'alarms']);
      // The same hosts as the allow-list of src/enrich/http.ts, and no other.
      expect(manifest['host_permissions']).toEqual([...ENRICH_PERMISSIONS]);
      expect(ENRICH_PERMISSIONS).toEqual([
        'https://*.wikipedia.org/*',
        'https://www.wikidata.org/*',
        'https://api.wikimedia.org/*',
        'https://www.treccani.it/*',
        'https://www.ilpost.it/*',
      ]);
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
