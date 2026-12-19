// The Google Takeout import: the streaming reader (src/import/takeout-reader.ts) on invented
// files fed in chunks of every size, and the scan (src/import/takeout.ts) on fake-indexeddb, read
// in-process instead of in the worker.

import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { identifyPage } from '../../src/core/keys';
import type { Visit } from '../../src/core/types';
import { openArchive, read, type ArchiveDb } from '../../src/db/index';
import { recordVisits, removePage } from '../../src/db/record';
import { run } from '../../src/import/history';
import { scanTakeout, SECTION_WINDOW, takeoutScan, type TakeoutReading } from '../../src/import/takeout';
import { MAX_STRING, readTakeoutFile, TakeoutError, TakeoutParser, type TakeoutEntry, type TakeoutRead } from '../../src/import/takeout-reader';

let counter = 0;
const open: ArchiveDb[] = [];

async function fresh(): Promise<ArchiveDb> {
  const db = await openArchive({ name: `takeout-${String(++counter)}` });
  open.push(db);
  return db;
}

afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

const T0 = Date.UTC(2019, 3, 1, 9, 0, 0);
const SECOND = 1000;

const ENTROPIA = 'https://it.wikipedia.org/wiki/Entropia';
const CALORE = 'https://it.wikipedia.org/wiki/Calore';
const HEAT = 'https://en.wikipedia.org/wiki/Heat';
const TRECCANI = 'https://www.treccani.it/enciclopedia/entropia/';
const ILPOST = 'https://www.ilpost.it/2019/03/30/una-notizia-di-prova/';
const OTHER = 'https://www.example.com/ricette/pane';

const encoder = new TextEncoder();

/** An entry as Takeout writes it, `at` seconds after T0. */
function entry(url: string, at: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    favicon_url: 'https://www.example.com/favicon.ico',
    page_transition: 'LINK',
    title: 'Una pagina',
    url,
    client_id: 'cGFnaW5hIGRpIHByb3Zh',
    time_usec: (T0 + at * SECOND) * 1000,
    ...extra,
  };
}

function takeoutJson(entries: unknown[], indent = 2): string {
  return JSON.stringify({ 'Browser History': entries }, null, indent);
}

/** A stream of `bytes` in chunks of `size` bytes, or cut at the given offsets. */
function streamOf(bytes: Uint8Array, cut: number | number[] = bytes.length || 1): ReadableStream<Uint8Array> {
  const offsets = typeof cut === 'number' ? [] : cut;
  const parts: Uint8Array[] = [];
  if (typeof cut === 'number') {
    for (let at = 0; at < bytes.length; at += cut) parts.push(bytes.slice(at, at + cut));
  } else {
    let start = 0;
    for (const at of [...offsets, bytes.length]) {
      parts.push(bytes.slice(start, at));
      start = at;
    }
  }
  return new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(part);
      controller.close();
    },
  });
}

/** Every entry the parser reads, and its report. */
function parse(bytes: Uint8Array, size = bytes.length || 1): { entries: TakeoutEntry[]; read: TakeoutRead } {
  const entries: TakeoutEntry[] = [];
  const parser = new TakeoutParser((item) => entries.push(item));
  for (let at = 0; at < bytes.length; at += size) {
    if (!parser.write(bytes.slice(at, at + size))) break;
  }
  return { entries, read: parser.end() };
}

function parseText(text: string, size?: number) {
  return parse(encoder.encode(text), size);
}

/** Reads in-process, as the worker does. */
const inProcess: TakeoutReading = (file, custom, options) => {
  const reading: Parameters<typeof readTakeoutFile>[1] = { custom };
  if (options.onProgress !== undefined) reading.onProgress = options.onProgress;
  return readTakeoutFile(file.stream(), reading);
};

function key(url: string): string {
  const identity = identifyPage(url);
  if (identity === null) throw new Error(`${url} is no tracked page`);
  return identity.key;
}

async function visits(db: ArchiveDb): Promise<Visit[]> {
  return read(db, ['visits'], (tx) => tx.objectStore('visits').index('time').getAll());
}

async function scanText(db: ArchiveDb, text: string, name = 'History.json') {
  return scanTakeout(new File([text], name, { type: 'application/json' }), db, { read: inProcess });
}

describe('the Takeout reader', () => {
  it('reads both file names, History.json and BrowserHistory.json, alike', async () => {
    const text = takeoutJson([entry(ENTROPIA, 0), entry(CALORE, 60), entry(OTHER, 120)]);
    const [history, browserHistory] = await Promise.all([
      scanText(await fresh(), text, 'History.json'),
      scanText(await fresh(), text, 'BrowserHistory.json'),
    ]);
    expect(history.visits.map((visit) => visit.key)).toEqual([key(ENTROPIA), key(CALORE)]);
    expect(browserHistory.visits).toEqual(history.visits);
    expect(browserHistory.file).toEqual(history.file);
    expect(history.file).toMatchObject({ entries: 3, read: 3, broken: 0, lists: ['Browser History'], complete: true });
    expect(history.other).toBe(1);
  });

  it('accepts a top-level array, or a list under another key, of entries with url and time_usec', () => {
    const entries = [entry(ENTROPIA, 0), entry(CALORE, 60)];
    const top = parseText(JSON.stringify(entries));
    expect(top.entries.map((item) => item.url)).toEqual([ENTROPIA, CALORE]);
    expect(top.read.lists).toEqual(['']);
    const other = parseText(JSON.stringify({ Version: 3, History: entries, 'Typed Url': [{ url: OTHER }] }));
    expect(other.entries).toHaveLength(2);
    expect(other.read).toMatchObject({ lists: ['History'], ignored: [{ name: 'Typed Url', entries: 1 }], keys: ['Version', 'History', 'Typed Url'] });
  });

  it('gives each entry its address, its time in milliseconds, its title and its transition', () => {
    const { entries } = parseText(takeoutJson([entry(ENTROPIA, 1.5, { page_transition: 'TYPED' }), { url: CALORE, time_usec: String((T0 + 2000) * 1000) }]));
    expect(entries).toEqual([
      { url: ENTROPIA, time: T0 + 1500, title: 'Una pagina', transition: 'TYPED' },
      { url: CALORE, time: T0 + 2000 },
    ]);
  });

  it('takes the transition from page_transition_qualifier when page_transition is missing', () => {
    const { entries } = parseText(
      JSON.stringify({
        'Browser History': [
          { url: ENTROPIA, time_usec: T0 * 1000, page_transition_qualifier: 'RELOAD' },
          { url: CALORE, time_usec: T0 * 1000, page_transition: 'TYPED', page_transition_qualifier: 'LINK' },
        ],
      }),
    );
    expect(entries.map((item) => item.transition)).toEqual(['RELOAD', 'TYPED']);
  });

  it('skips a UTF-8 byte order mark', () => {
    const body = encoder.encode(takeoutJson([entry(ENTROPIA, 0, { title: 'Entropia è disordine' })]));
    const withBom = new Uint8Array([0xef, 0xbb, 0xbf, ...body]);
    const { entries, read: report } = parse(withBom);
    expect(entries.map((item) => item.title)).toEqual(['Entropia è disordine']);
    expect(report.complete).toBe(true);
    // Fed one byte at a time, the mark is split too.
    expect(parse(withBom, 1).entries).toEqual(entries);
  });

  it('reads escapes and multi-byte characters, raw or escaped', () => {
    const text =
      '{"Browser History":[{"url":"https://it.wikipedia.org/wiki/Citt\\u00e0","time_usec":1554109200000000,' +
      '"title":"Citt\\u00e0 \\"vecchia\\" \\\\ \\/ \\b\\f\\n\\r\\t \\ud83d\\ude00 è 日本 😀"}]}';
    const { entries } = parseText(text);
    expect(entries).toEqual([
      { url: 'https://it.wikipedia.org/wiki/Città', time: 1554109200000, title: 'Città "vecchia" \\ / \b\f\n\r\t 😀 è 日本 😀' },
    ]);
  });

  it('gives the same result wherever the chunks break, inside strings, escapes, characters, numbers and literals', () => {
    const text =
      '﻿{ "Browser History" : [ ' +
      '{"url":"https://it.wikipedia.org/wiki/Citt\\u00e0","title":"Città \\"è\\" 日本 \\ud83d\\ude00 😀","time_usec":1554109200000000,"page_transition":"LINK","x":[true,false,null,-1.5e3]},' +
      '{"url":"https://it.wikipedia.org/wiki/Calore","time_usec":"1554109260000000","extra":{"a":{"b":"}]\\""}}},' +
      '{"url":42,"time_usec":1}, 7, null ] , "Altro" : {"k":"v"} }\n';
    const bytes = encoder.encode(text);
    const whole = parse(bytes);
    expect(whole.entries).toHaveLength(2);
    expect(whole.read).toMatchObject({ entries: 5, read: 2, broken: 3, complete: true });
    // Two chunks, cut at every byte; then chunks of 1, 2, 3 and 7 bytes.
    for (let cut = 1; cut < bytes.length; cut++) {
      const entries: TakeoutEntry[] = [];
      const parser = new TakeoutParser((item) => entries.push(item));
      parser.write(bytes.slice(0, cut));
      parser.write(bytes.slice(cut));
      expect({ cut, entries, read: parser.end() }).toEqual({ cut, ...whole });
    }
    for (const size of [1, 2, 3, 7]) expect(parse(bytes, size)).toEqual(whole);
  });

  it('ignores keys it does not know and counts them by name', () => {
    const { entries, read: report } = parseText(
      takeoutJson([
        entry(ENTROPIA, 0, { ptoken: { nested: [1, { url: OTHER, time_usec: 1 }] }, tags: ['a', 'b'], visited: true }),
        entry(CALORE, 60),
      ]),
    );
    expect(entries.map((item) => item.url)).toEqual([ENTROPIA, CALORE]);
    expect(report.broken).toBe(0);
    expect(report.fields).toEqual([
      { name: 'client_id', count: 2 },
      { name: 'favicon_url', count: 2 },
      { name: 'page_transition', count: 2 },
      { name: 'time_usec', count: 2 },
      { name: 'title', count: 2 },
      { name: 'url', count: 2 },
      { name: 'ptoken', count: 1 },
      { name: 'tags', count: 1 },
      { name: 'visited', count: 1 },
    ]);
  });

  it('counts broken entries and goes on reading', () => {
    const broken = [
      { title: 'senza indirizzo', time_usec: 1 },
      { url: ENTROPIA },
      { url: ENTROPIA, time_usec: 'ieri' },
      { url: ENTROPIA, time_usec: -5 },
      { url: '', time_usec: 1 },
      { url: null, time_usec: 1 },
      { url: { href: ENTROPIA }, time_usec: 1 },
      // What Google's schema says an encrypted history holds instead of an entry.
      'Your data is encrypted and cannot be exported',
      12,
      [ENTROPIA, 1],
      { url: `https://it.wikipedia.org/wiki/${'A'.repeat(MAX_STRING)}`, time_usec: 1 },
    ];
    const { entries, read: report } = parseText(takeoutJson([entry(ENTROPIA, 0), ...broken, entry(CALORE, 60)], 0));
    expect(entries.map((item) => item.url)).toEqual([ENTROPIA, CALORE]);
    expect(report).toMatchObject({ entries: 13, read: 2, broken: broken.length, complete: true });
  });

  it('keeps what it read before a file breaks off, and says so', () => {
    const text = takeoutJson([entry(ENTROPIA, 0), entry(CALORE, 60), entry(HEAT, 120)]);
    const cut = text.slice(0, text.lastIndexOf(HEAT) + 10);
    const { entries, read: report } = parseText(cut);
    expect(entries.map((item) => item.url)).toEqual([ENTROPIA, CALORE]);
    expect(report.complete).toBe(false);
    expect(report.problem).toBe('the file ends in the middle of its data');
    const garbled = parseText(text.replace(`"url": "${HEAT}"`, `"url" "${HEAT}"`), 64);
    expect(garbled.entries).toHaveLength(2);
    expect(garbled.read.problem).toMatch(/^unexpected "\\"" at character \d+$/);
  });

  describe('refuses a file that is not Takeout, with a message saying what to choose', () => {
    const choose = /Choose History\.json \(or BrowserHistory\.json\) in the Takeout\/Chrome folder/;

    it.each([
      ['JSON without a list', JSON.stringify({ Bookmarks: { roots: {} }, version: 1 })],
      ['a list of other things', JSON.stringify({ Devices: [{ name: 'telefono', os: 'Android' }] })],
      ['a top-level array of other things', '[1, 2, {"title": "x"}]'],
      ['a number', '42'],
    ])('%s', (_, text) => {
      expect(() => parseText(text)).toThrow(TakeoutError);
      expect(() => parseText(text)).toThrow(/^This file is not Chrome's history from Google Takeout: it has no list of entries with "url" and "time_usec"\./);
      expect(() => parseText(text)).toThrow(choose);
    });

    it('a file that is not JSON, at the first character that breaks it', () => {
      const html = '<!doctype html><title>Takeout</title>';
      expect(() => parseText(html)).toThrow(/^This file is not JSON \(unexpected "<" at character 1\), so it is not Chrome's history/);
      // A large one is refused at once, not read to its end.
      const parser = new TakeoutParser(() => undefined);
      expect(() => parser.write(encoder.encode(`${html}${' '.repeat(1000)}`))).toThrow(TakeoutError);
    });

    it('a compressed archive, before reading it', () => {
      const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
      const gzip = new Uint8Array([0x1f, 0x8b, 0x08, 0x00]);
      for (const bytes of [zip, gzip]) {
        expect(() => parse(bytes)).toThrow(/^This is a compressed archive, not the history itself\. Extract it first\./);
        expect(() => parse(bytes)).toThrow(choose);
      }
    });

    it('an empty file', () => {
      expect(() => parse(new Uint8Array())).toThrow(/^The file is empty\./);
    });

    it('through the scan, as a TakeoutError', async () => {
      await expect(scanText(await fresh(), '{"Autofill": []}')).rejects.toThrow(TakeoutError);
    });
  });

  it('accepts an empty Browser History, which is Takeout with nothing in it', () => {
    expect(parseText('{"Browser History": []}').read).toMatchObject({ entries: 0, read: 0, lists: ['Browser History'] });
  });

  it('keeps the entries of the tracked sites, cleaned as live tracking cleans them, and counts the rest', async () => {
    const text = takeoutJson([
      entry(ENTROPIA, 0, { title: 'Entropia - Wikipedia' }),
      entry(OTHER, 30),
      entry(TRECCANI, 60, { title: 'entropia | Treccani' }),
      entry('chrome://settings/', 90),
      entry(ILPOST, 120, { title: ILPOST }),
    ]);
    const progress: number[] = [];
    const bytes = encoder.encode(text);
    const file = await readTakeoutFile(streamOf(bytes, 100), { onProgress: (n) => progress.push(n) });
    expect(file.visits).toEqual([
      { url: ENTROPIA, time: T0, key: key(ENTROPIA), site: 'wikipedia', title: 'Entropia', transition: 'LINK' },
      { url: TRECCANI, time: T0 + 60 * SECOND, key: key(TRECCANI), site: 'treccani', title: 'entropia', transition: 'LINK' },
      { url: ILPOST, time: T0 + 120 * SECOND, key: key(ILPOST), site: 'ilpost', transition: 'LINK' },
    ]);
    expect(file.other).toBe(2);
    expect(progress.at(-1)).toBe(bytes.length);
    expect(progress).toHaveLength(Math.ceil(bytes.length / 100));
  });
});

describe('the Takeout scan', () => {
  it('keeps visits, oldest first, as `takeout`, and leaves out reloads, subframes, steps back and section jumps', async () => {
    const db = await fresh();
    const text = takeoutJson([
      // Newest first, as Takeout writes them.
      entry(`${CALORE}#Storia`, 3600 + 31 * 60, { page_transition: 'LINK' }),
      entry(`${ENTROPIA}#Storia`, 3600, { page_transition: 'LINK' }),
      entry(CALORE, 300, { page_transition: 'LINK|FORWARD_BACK' }),
      entry(ENTROPIA, 240, { page_transition: 'AUTO_SUBFRAME' }),
      entry(ENTROPIA, 180, { page_transition: 'RELOAD' }),
      entry(`${ENTROPIA}#Definizione`, 120, { page_transition: 'LINK' }),
      entry(CALORE, 60, { page_transition: 'TYPED' }),
      entry(ENTROPIA, 0, { page_transition: 'LINK' }),
      entry(HEAT, 30, { page_transition: 'MYSTERY' }),
    ]);
    const scanned = await scanText(db, text);
    // The section of Entropia 57 minutes after its reload is a visit; Calore's 31 minutes after its last visit too.
    expect(scanned.visits.map((visit) => [visit.input.url, visit.input.time - T0, visit.input.how, visit.input.source])).toEqual([
      [ENTROPIA, 0, 'link', 'takeout'],
      [HEAT, 30 * SECOND, 'other', 'takeout'],
      [CALORE, 60 * SECOND, 'typed', 'takeout'],
      [`${ENTROPIA}#Storia`, 3600 * SECOND, 'link', 'takeout'],
      [`${CALORE}#Storia`, (3600 + 31 * 60) * SECOND, 'link', 'takeout'],
    ]);
    expect(scanned.repeats).toBe(4);
    expect(scanned.visits.every((visit) => visit.from === undefined)).toBe(true);
    expect(scanned.sites.map((site) => [site.site, site.pages, site.visits, site.first - T0, site.last - T0, site.added, site.known])).toEqual([
      ['wikipedia', 3, 5, 0, (3600 + 31 * 60) * SECOND, 5, 0],
    ]);
  });

  it('takes a section jump only within the window after its page', async () => {
    const db = await fresh();
    const empty = parseText('{"Browser History": []}').read;
    const at = (gap: number) =>
      takeoutScan(db, {
        visits: [
          { url: ENTROPIA, time: T0, key: key(ENTROPIA), site: 'wikipedia' },
          { url: `${ENTROPIA}#Storia`, time: T0 + gap, key: key(ENTROPIA), site: 'wikipedia' },
        ],
        other: 0,
        read: empty,
      });
    expect((await at(SECTION_WINDOW - 1)).visits).toHaveLength(1);
    expect((await at(SECTION_WINDOW)).visits).toHaveLength(2);
  });

  it('imports through run with the same report, and importing again changes nothing', async () => {
    const db = await fresh();
    const text = takeoutJson([entry(TRECCANI, 120), entry(CALORE, 60), entry(ENTROPIA, 0), entry(ENTROPIA, 1)]);
    const scanned = await scanText(db, text);
    const report = await run(db, scanned, { sites: ['wikipedia', 'treccani'] });
    // The two reports of Entropia a second apart are one visit.
    expect(report).toEqual({ added: 3, known: 1, skipped: 0, invalid: 0, cancelled: false });
    const once = await visits(db);
    expect(once.map((visit) => [visit.page, visit.source, visit.from])).toEqual([
      [key(ENTROPIA), 'takeout', undefined],
      [key(CALORE), 'takeout', undefined],
      [key(TRECCANI), 'takeout', undefined],
    ]);
    const again = await scanText(db, text);
    expect(again.sites.map((site) => [site.site, site.added, site.known])).toEqual([
      ['wikipedia', 0, 3],
      ['treccani', 0, 1],
    ]);
    expect(await run(db, again, { sites: ['wikipedia', 'treccani'] })).toEqual({ added: 0, known: 4, skipped: 0, invalid: 0, cancelled: false });
    expect(await visits(db)).toEqual(once);
  });

  it('adds nothing for visits live tracking or Chrome history already recorded, and skips removed pages', async () => {
    const db = await fresh();
    await recordVisits(db, [
      { url: ENTROPIA, time: T0 + 2, how: 'link', source: 'live', fromUrl: CALORE },
      { url: CALORE, time: T0 - 60 * SECOND, how: 'typed', source: 'history' },
      { url: HEAT, time: T0 - 3600 * SECOND, how: 'typed', source: 'live' },
    ]);
    await removePage(db, key(HEAT));
    const scanned = await scanText(db, takeoutJson([entry(ENTROPIA, 0), entry(CALORE, -60), entry(HEAT, -3600), entry(HEAT, -7200)]));
    expect(scanned.sites).toMatchObject([{ site: 'wikipedia', visits: 4, added: 0, known: 2, removed: 2 }]);
    const before = await visits(db);
    expect(await run(db, scanned, { sites: ['wikipedia'] })).toEqual({ added: 0, known: 2, skipped: 2, invalid: 0, cancelled: false });
    const after = await visits(db);
    expect(after.map((visit) => [visit.page, visit.from, visit.source])).toEqual(before.map((visit) => [visit.page, visit.from, visit.source]));
  });

  it('reports the bytes read against the file size, and stops when cancelled', async () => {
    const db = await fresh();
    const text = takeoutJson([entry(ENTROPIA, 0)]);
    const file = new File([text], 'History.json');
    const seen: [number, number][] = [];
    await scanTakeout(file, db, { read: inProcess, onProgress: (bytes, total) => seen.push([bytes, total]) });
    expect(seen.at(-1)).toEqual([file.size, file.size]);

    const controller = new AbortController();
    const reading: TakeoutReading = async (blob, custom, options) => {
      const result = await inProcess(blob, custom, options);
      controller.abort(new Error('cancelled'));
      return result;
    };
    await expect(scanTakeout(file, db, { read: reading, signal: controller.signal })).rejects.toThrow('cancelled');
  });
});
