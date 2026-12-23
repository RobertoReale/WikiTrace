import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALLOWED, explainedFinding } from '../../scripts/firefox-lint-allowed.mjs';
import { extensionIdFromKey, manifestFor } from '../../scripts/manifest.mjs';
import { SYNC_PERMISSIONS } from '../../src/background/sync';
import { ENRICH_PERMISSIONS } from '../../src/enrich/http';
import { READER_MATCHES } from '../../src/enrich/tab-page';
import { HOST_PERMISSIONS } from '../../src/ui/hosts';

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

  it('asks Firefox for 153, the first to give webNavigation events their documentId, which tracking needs', () => {
    const firefox = manifestFor(source, 'firefox', '2.0.0');
    // The same id as version 1's manifest, so that Firefox updates it in place.
    const v1 = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')) as { browser_specific_settings: { gecko: { id: string } } };
    expect(firefox['browser_specific_settings']).toEqual({
      gecko: {
        id: v1.browser_specific_settings.gecko.id,
        strict_min_version: '153.0',
        data_collection_permissions: { required: ['none'], optional: [] },
      },
    });
    // The bundle is built for the same Firefox.
    expect(readFileSync(join(root, 'scripts', 'build.mjs'), 'utf8')).toContain("firefox: 'firefox153'");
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
      // The dashboard's notice of blocked sites checks the same list.
      expect(manifest['host_permissions']).toEqual(HOST_PERMISSIONS);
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

describe('the web-ext lint warnings explained in docs/decisions.md', () => {
  it('lets through only innerHTML in the bundles of Preact and sigma, and nothing else', () => {
    expect(explainedFinding({ code: 'UNSAFE_VAR_ASSIGNMENT', file: 'dashboard.js' })).toBe(true);
    expect(explainedFinding({ code: 'UNSAFE_VAR_ASSIGNMENT', file: 'popup.js' })).toBe(true);
    expect(explainedFinding({ code: 'UNSAFE_VAR_ASSIGNMENT', file: 'chunks\\renderer-ZSIYFRDP.js' })).toBe(true);
    // The same warning in any other file, as in the background script or the tab reader, is not explained.
    expect(explainedFinding({ code: 'UNSAFE_VAR_ASSIGNMENT', file: 'background.js' })).toBe(false);
    expect(explainedFinding({ code: 'UNSAFE_VAR_ASSIGNMENT', file: 'chunks/explore-ABC123.js' })).toBe(false);
    expect(explainedFinding({ code: 'UNSAFE_VAR_ASSIGNMENT' })).toBe(false);
    // Nor any other warning in those files.
    expect(explainedFinding({ code: 'DANGEROUS_EVAL', file: 'dashboard.js' })).toBe(false);
    expect(explainedFinding({ code: 'MANIFEST_FIELD_UNSUPPORTED', file: 'manifest.json' })).toBe(false);
  });

  it('names each explained code in docs/decisions.md', () => {
    const decisions = readFileSync(join(root, 'docs', 'decisions.md'), 'utf8');
    for (const allowed of ALLOWED) expect(decisions).toContain(allowed.code);
  });
});

describe('extensionIdFromKey', () => {
  it('derives the extension id from the committed public key', () => {
    const { key } = manifestFor(source, 'chrome', '2.0.0');
    // The end-to-end test checks this against the id Chromium itself gives the extension.
    expect(extensionIdFromKey(key as string)).toBe('apokomdbmjofpghmkgeenkgcmffnfbgl');
  });
});
