// Settings (BRIEF.md section 11). Task 6.3 built what decides recording: the pause of everything,
// the switch of each site, and the sites the owner added, which can be added here as in the popup
// and removed. Removing a site asks whether its pages go too; either way Undo puts things back.
// Task 6.5 added online lookups and what each sends (lookups.tsx), backup (backup.tsx) and "Delete
// everything" (delete.tsx). The theme is chosen in the header, over every view. Sync is task 6.6.

import { useState } from 'preact/hooks';
import type { Tracking } from '../../core/navigation';
import { DEFAULT_SITES } from '../../core/sites';
import type { RemovedPage } from '../../db/record';
import { loadTracking, pauseSite, saveSettings } from '../../db/settings';
import { addCustomSite, pagesOfSite, removeCustomSite } from '../../db/sites';
import { archive, useArchive } from '../archive';
import { removePages, undoRemovals } from '../library/remove';
import { showToast } from '../toasts';
import { BackupSection } from './backup';
import { DeleteSection } from './delete';
import { LookupsSection } from './lookups';

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Runs a change, and says so in a toast when it fails: the view reads the archive again by itself. */
async function change(what: string, run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch (error) {
    showToast(`${what} did not work: ${message(error)}`, { kind: 'error' });
  }
}

function SiteSwitch({ site, label, tracking }: { site: string; label: string; tracking: Tracking }) {
  const recorded = !tracking.settings.pausedSites.includes(site);
  return (
    <label class="settings-switch">
      <input
        type="checkbox"
        checked={recorded}
        onChange={(event) => {
          const on = event.currentTarget.checked;
          void change(`Changing ${label}`, async () => pauseSite(await archive(), site, !on));
        }}
      />{' '}
      Record {label}
    </label>
  );
}

/** The question removing a site asks: with how many pages it has, keep them or remove them too. */
interface Removing {
  host: string;
  /** The keys of its pages, once counted. */
  pages?: string[];
}

function CustomSites({ tracking }: { tracking: Tracking }) {
  const [removing, setRemoving] = useState<Removing | null>(null);

  const ask = (host: string): void => {
    setRemoving({ host });
    void change('Counting its pages', async () => {
      const pages = await pagesOfSite(await archive(), host, tracking.custom);
      setRemoving((current) => (current?.host === host ? { host, pages: pages.map((page) => page.key) } : current));
    });
  };

  const remove = (host: string, keys: readonly string[]): void => {
    setRemoving(null);
    void change(`Removing ${host}`, async () => {
      const db = await archive();
      await removeCustomSite(db, host);
      const removals: RemovedPage[] = keys.length > 0 ? await removePages(db, keys) : [];
      const text = keys.length > 0 ? `${host} and its ${plural(removals.length, 'page', 'pages')} are removed.` : `${host} is no longer tracked. Its pages stay.`;
      showToast(text, {
        timeout: 10_000,
        action: {
          label: 'Undo',
          run: () => {
            void change('Undo', async () => {
              const again = await archive();
              await addCustomSite(again, host);
              await undoRemovals(again, removals);
              showToast(`${host} is back.`);
            });
          },
        },
      });
    });
  };

  if (tracking.custom.length === 0) {
    return <p class="muted">No site added yet. Add one below, or use "Track this site" in the popup on any of its pages.</p>;
  }
  return (
    <ul class="settings-sites" aria-label="Sites you added">
      {tracking.custom.map(({ host }) => (
        <li key={host} class="settings-site">
          <SiteSwitch site={host} label={host} tracking={tracking} />
          {removing?.host === host ? (
            <div class="settings-question" role="group" aria-label={`Remove ${host}`}>
              {removing.pages === undefined ? (
                <p class="muted">Counting its pages…</p>
              ) : (
                <>
                  <p>
                    Stop tracking {host}? The archive holds {plural(removing.pages.length, 'page', 'pages')} of it.
                  </p>
                  <div class="settings-buttons">
                    <button type="button" class="btn-secondary" onClick={() => { remove(host, []); }}>
                      Keep its pages
                    </button>
                    {removing.pages.length > 0 && (
                      <button type="button" class="btn-danger-filled" onClick={() => { remove(host, removing.pages ?? []); }}>
                        Remove its pages too
                      </button>
                    )}
                    <button type="button" class="btn-link" onClick={() => { setRemoving(null); }}>
                      Cancel
                    </button>
                  </div>
                </>
              )}
            </div>
          ) : (
            <button type="button" class="btn-link" onClick={() => { ask(host); }} aria-label={`Remove ${host}`}>
              Remove
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

function AddSite() {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      class="settings-add"
      onSubmit={(event) => {
        event.preventDefault();
        void change('Adding the site', async () => {
          const added = await addCustomSite(await archive(), text);
          if (added === null) {
            setError('That names no site WikiTrace can add: give a host such as example.org, or an address of the site. Wikipedia, Treccani and Il Post are tracked already.');
            return;
          }
          setError(null);
          setText('');
          showToast(added.added ? `${added.host} is tracked: your next visit to it is recorded.` : `${added.host} was tracked already.`);
        });
      }}
    >
      <label>
        Add a site{' '}
        <input
          type="text"
          value={text}
          placeholder="example.org"
          spellcheck={false}
          autoComplete="off"
          aria-invalid={error !== null}
          aria-describedby={error !== null ? 'settings-add-error' : undefined}
          onInput={(event) => { setText(event.currentTarget.value); }}
        />
      </label>{' '}
      <button type="submit" class="btn-primary" disabled={text.trim() === ''}>
        Track this site
      </button>
      {error !== null && (
        <p id="settings-add-error" class="settings-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

export function SettingsView() {
  const loaded = useArchive(['meta'], loadTracking);
  if (!loaded.ready) return <p class="muted">Reading the settings…</p>;
  const tracking = loaded.value;
  const paused = tracking.settings.paused;
  return (
    <div class="settings">
      <section class="settings-section" aria-labelledby="settings-recording">
        <h3 id="settings-recording">Recording</h3>
        <label class="settings-switch">
          <input
            type="checkbox"
            checked={paused}
            onChange={(event) => {
              const on = event.currentTarget.checked;
              void change('Pausing', async () => saveSettings(await archive(), { paused: on }));
            }}
          />{' '}
          Pause everything
        </label>
        <p class="muted">{paused ? 'Nothing is recorded until you turn this off.' : 'Pages of the sites below are recorded as you read them.'}</p>
        <ul class="settings-sites" aria-label="Sites tracked by default">
          {DEFAULT_SITES.map((site) => (
            <li key={site.id} class="settings-site">
              <SiteSwitch site={site.id} label={site.name} tracking={tracking} />
            </li>
          ))}
        </ul>
      </section>
      <section class="settings-section" aria-labelledby="settings-custom">
        <h3 id="settings-custom">Other sites</h3>
        <p class="muted">Every page of a site you add, and of its subdomains, is recorded.</p>
        <CustomSites tracking={tracking} />
        <AddSite />
      </section>
      <LookupsSection settings={tracking.settings} />
      <BackupSection />
      <p class="muted">Sync between your browsers comes with a later version of WikiTrace 2.</p>
      <DeleteSection />
    </div>
  );
}
