// Bundled by tracking.spec.ts and run in the extension's service worker: reads what live
// tracking recorded and changes the settings, with the extension's own code. Not part of the
// extension's build, which carries no test hook.

import type { Settings } from '../../src/core/settings';
import { openArchive, read } from '../../src/db/index';
import { saveSettings } from '../../src/db/settings';

export interface RecordedVisit {
  page: string;
  time: number;
  /** Set when a later report joined the visit (BRIEF.md section 5). */
  until?: number;
  from?: string;
  how: string;
  source: string;
}

export interface RecordedPage {
  key: string;
  title: string;
  visitCount: number;
}

/** What enrichment saved about a page, with its hashes as a plain array. */
export interface RecordedFacts {
  key: string;
  qid?: string;
  description?: string;
  rawTopics: Record<string, number>;
  /** The page's title as its site writes it, and the Treccani work (`treccani`, `ilpost`). */
  title?: string;
  work?: string;
  categories: string[];
  tags: string[];
  titleHashes: number[];
  linkHashes: number[];
  /** A fetch of the links not finished yet: where it goes on, and how many links it has read. */
  linksCursor?: { next: Record<string, string>; read: number };
  status: string;
}

export interface ArchiveReader {
  /** Every visit, oldest first. */
  visits(): Promise<RecordedVisit[]>;
  pages(): Promise<RecordedPage[]>;
  aliases(): Promise<{ alias: string; key: string }[]>;
  facts(): Promise<RecordedFacts[]>;
  saveSettings(changes: Partial<Settings>): Promise<Settings>;
}

async function visits(): Promise<RecordedVisit[]> {
  const db = await openArchive();
  try {
    const all = await read(db, ['visits'], (tx) => tx.objectStore('visits').index('time').getAll());
    return all.map(({ page, time, until, from, how, source }) => {
      const visit: RecordedVisit = { page, time, how, source };
      if (until !== undefined) visit.until = until;
      if (from !== undefined) visit.from = from;
      return visit;
    });
  } finally {
    db.close();
  }
}

async function pages(): Promise<RecordedPage[]> {
  const db = await openArchive();
  try {
    const all = await read(db, ['pages'], (tx) => tx.objectStore('pages').getAll());
    return all.map(({ key, title, visitCount }) => ({ key, title, visitCount }));
  } finally {
    db.close();
  }
}

async function aliases(): Promise<{ alias: string; key: string }[]> {
  const db = await openArchive();
  try {
    return await read(db, ['aliases'], (tx) => tx.objectStore('aliases').getAll());
  } finally {
    db.close();
  }
}

async function facts(): Promise<RecordedFacts[]> {
  const db = await openArchive();
  try {
    const all = await read(db, ['facts'], (tx) => tx.objectStore('facts').getAll());
    return all.map(({ key, qid, description, rawTopics, title, work, categories, tags, titleHashes, linkHashes, linksCursor, status }) => {
      const recorded: RecordedFacts = { key, rawTopics, categories, tags, titleHashes: [...titleHashes], linkHashes: [...linkHashes], status };
      if (title !== undefined) recorded.title = title;
      if (work !== undefined) recorded.work = work;
      if (linksCursor !== undefined) recorded.linksCursor = { next: linksCursor.next, read: linksCursor.hashes.length };
      if (qid !== undefined) recorded.qid = qid;
      if (description !== undefined) recorded.description = description;
      return recorded;
    });
  } finally {
    db.close();
  }
}

async function save(changes: Partial<Settings>): Promise<Settings> {
  const db = await openArchive();
  try {
    return await saveSettings(db, changes);
  } finally {
    db.close();
  }
}

(globalThis as unknown as { archiveReader: ArchiveReader }).archiveReader = { visits, pages, aliases, facts, saveSettings: save };
