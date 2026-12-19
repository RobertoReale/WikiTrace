// The owner's settings, kept in the `meta` store under `settings` (BRIEF.md section 5): the global
// pause and the per-site switch live tracking reads, and the top-up's switch. Later tasks add their own
// fields to the same record, so readers keep what they do not know.

/** The `meta` record that holds the settings. */
export const SETTINGS_META = 'settings';

export interface Settings {
  /** Nothing is recorded while this is on. */
  paused: boolean;
  /** Sites not recorded, as `siteSwitch` names them: `wikipedia`, `treccani`, `ilpost` or a custom site's host. */
  pausedSites: string[];
  /** Whether Chrome's history is imported again at browser start and once a day (PLAN.md task 2.7). */
  topUp: boolean;
}

export const DEFAULT_SETTINGS: Readonly<Settings> = { paused: false, pausedSites: [], topUp: true };

/**
 * The settings in a stored value, whatever it holds: a field that is missing or not of its type
 * takes its default, so a damaged record never stops tracking.
 */
export function parseSettings(value: unknown): Settings {
  const record = typeof value === 'object' && value !== null ? (value as Partial<Record<keyof Settings, unknown>>) : {};
  const sites = Array.isArray(record.pausedSites) ? (record.pausedSites as unknown[]) : [];
  return {
    paused: record.paused === true,
    pausedSites: [...new Set(sites.filter((site): site is string => typeof site === 'string'))],
    // On unless turned off: a damaged record must not stop the archive from catching up.
    topUp: record.topUp !== false,
  };
}
