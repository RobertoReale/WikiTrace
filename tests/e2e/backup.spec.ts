// Backup and "Delete everything" in Settings (PLAN.md task 6.5, BRIEF.md section 13), in the built
// extension: an archive never backed up brings the reminder, which a backup ends; the backup the
// owner downloads holds no token or passphrase; "Delete everything" asks
// for a word, then empties the archive; importing the file gives back the archive as it was, its
// settings and theme included; a backup made by a newer version is refused clearly, and changes
// nothing. The archive is filled and read with the extension's own code (backup-driver.ts,
// bundled here) in an extension page; everything else goes through the page as the owner would.

import type { BrowserContext, Page } from '@playwright/test';
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BACKUP_FORMAT, BACKUP_VERSION } from '../../src/core/backup';
import type { BackupDriver, Snapshot } from './backup-driver';
import { expect, root, test } from './harness';

const T0 = Date.UTC(2026, 9, 1, 9, 0, 0);
const SECRETS = ['ghp_tokenThatMustNeverLeave0123456789', 'a passphrase that must never leave'];

interface Global {
  backupDriver: BackupDriver;
}

let driverCode: string | undefined;

async function driverBundle(): Promise<string> {
  if (driverCode === undefined) {
    const result = await build({
      entryPoints: [join(root, 'tests', 'e2e', 'backup-driver.ts')],
      bundle: true,
      write: false,
      format: 'iife',
      target: 'chrome120',
      logLevel: 'warning',
    });
    driverCode = result.outputFiles[0]?.text;
    if (driverCode === undefined) throw new Error('esbuild wrote no bundle');
  }
  return driverCode;
}

/** The Settings tab, with the driver loaded and the archive filled. */
async function filledSettings(context: BrowserContext, extensionId: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/dashboard.html#/settings`);
  await page.evaluate(await driverBundle());
  await page.evaluate(([t0, secrets]) => (globalThis as unknown as Global).backupDriver.fill(t0, secrets), [T0, SECRETS] as const);
  return page;
}

function snapshot(page: Page): Promise<Snapshot> {
  return page.evaluate(() => (globalThis as unknown as Global).backupDriver.snapshot());
}

/**
 * What a backup gives back: the owner's records, settings and sites. Not enrichment (`facts`,
 * `jobs`), which the queue does again, nor the queue's own `meta` records, which it writes when it
 * wakes; nor sync's secrets, which stay on the device.
 */
function owned(s: Snapshot) {
  const { pages, visits, aliases, overrides, removed, reading, settings, sites } = s;
  return { pages, visits, aliases, overrides, removed, reading, settings, sites };
}

test('a backup downloaded from Settings, then "Delete everything", then the backup imported: the archive is as it was, and the file holds no secret', async ({ context, extensionId }) => {
  // Four steps through the page; a browser with the extension takes some 20 s to start and close on the owner's loaded machine.
  test.setTimeout(180_000);
  const page = await filledSettings(context, extensionId);
  await page.getByLabel('Theme').selectOption('dark');
  let file = '';

  await test.step('the archive, never backed up and holding visits older than 30 days, brings the reminder; "Download a backup" saves one file, with no token or passphrase in it, and ends it', async () => {
    const reminder = page.getByRole('region', { name: 'Backup reminder' });
    await expect(reminder).toContainText('Your archive has never been backed up');
    const downloading = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download a backup', exact: true }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toMatch(/^wikitrace-backup-\d{4}-\d{2}-\d{2}\.json$/);
    file = await download.path();
    const text = readFileSync(file, 'utf8');
    for (const secret of SECRETS) expect(text).not.toContain(secret);
    expect(text).not.toMatch(/token|passphrase/i);
    const backup = JSON.parse(text) as { format: string; version: number; records: { pages: unknown[] }; settings: unknown };
    expect([backup.format, backup.version]).toEqual([BACKUP_FORMAT, BACKUP_VERSION]);
    expect(backup.records.pages.length).toBeGreaterThan(5);
    expect(backup.settings).toEqual({ paused: false, pausedSites: ['ilpost'], topUp: true, lookups: false, theme: 'dark' });
    await expect(page.getByText(/^Last backup: /)).toBeVisible();
    await expect(reminder).toHaveCount(0);
  });
  const before = await snapshot(page);
  expect(before.pages.length).toBeGreaterThan(5);
  expect(before.meta).toContain('sync');

  await test.step('"Delete everything" asks for the word, offers a backup first, then empties the archive', async () => {
    await page.getByRole('button', { name: 'Delete everything…' }).click();
    const question = page.getByRole('form', { name: 'Delete everything' });
    await expect(question.getByRole('button', { name: 'Download a backup first' })).toBeVisible();
    const confirm = question.getByRole('button', { name: 'Delete everything', exact: true });
    await expect(confirm).toBeDisabled();
    const word = question.getByRole('textbox');
    await word.fill('delet');
    await expect(confirm).toBeDisabled();
    await word.fill('delete');
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(page.getByText('Everything is deleted.', { exact: false })).toBeVisible();
    await expect.poll(async () => ({ ...(await snapshot(page)).counts, meta: 0 })).toEqual({ pages: 0, visits: 0, aliases: 0, facts: 0, jobs: 0, overrides: 0, removed: 0, reading: 0, derived: 0, meta: 0 });
    // Of `meta`, the schema's version, and the queue's records, which it writes when it wakes on an empty archive.
    expect((await snapshot(page)).meta.filter((name) => !name.startsWith('enrich-'))).toEqual(['schemaVersion']);
    await expect(page.getByLabel('Theme')).toHaveValue('system');
    await expect(page.getByText('No backup made yet.')).toBeVisible();
  });

  await test.step('importing the backup gives back every record, the settings and the theme; the secrets stay gone', async () => {
    await page.getByLabel('Import a backup').setInputFiles(file);
    await expect(page.getByRole('status').filter({ hasText: 'Backup imported.' })).toContainText('Its settings were restored too.');
    const after = await snapshot(page);
    expect(owned(after)).toEqual(owned(before));
    expect(after.meta).not.toContain('sync');
    expect(after.meta).toContain('backup');
    await expect(page.getByLabel('Theme')).toHaveValue('dark');
    await expect(page.getByText(/^Last backup: /)).toBeVisible();
  });

  await test.step('importing it again changes nothing', async () => {
    await page.getByLabel('Import a backup').setInputFiles(file);
    await expect(page.getByRole('status').filter({ hasText: 'Backup imported.' })).toContainText('(0 new ones)');
    expect(owned(await snapshot(page))).toEqual(owned(before));
  });
});

test('a backup made by a newer version is refused clearly, and nothing changes', async ({ context, extensionId }) => {
  test.setTimeout(120_000);
  const page = await filledSettings(context, extensionId);
  const before = await snapshot(page);
  const newer = { format: BACKUP_FORMAT, version: BACKUP_VERSION + 1, exportedAt: T0, app: '3.0.0', records: { pages: [], visits: [] }, settings: { lookups: true } };
  await page.getByLabel('Import a backup').setInputFiles({ name: 'wikitrace-backup-2027-01-01.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(newer)) });
  await expect(page.getByRole('alert')).toHaveText(
    `This backup was made by a newer version of WikiTrace (backup format ${String(BACKUP_VERSION + 1)}; this version reads format ${String(BACKUP_VERSION)}). Update WikiTrace, then import it again. Nothing was changed.`,
  );
  expect(owned(await snapshot(page))).toEqual(owned(before));
});
