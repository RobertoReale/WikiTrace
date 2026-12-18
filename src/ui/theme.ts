// The theme follows the system unless the owner chose one. The choice is kept in the page's
// `localStorage`, which is read synchronously, so the first paint already has the right colours;
// the archive would answer only after it.

import { computed, effect, signal } from '@preact/signals';

export type ThemeChoice = 'system' | 'light' | 'dark';
export type Theme = Exclude<ThemeChoice, 'system'>;

export const THEME_CHOICES: readonly { id: ThemeChoice; label: string }[] = [
  { id: 'system', label: 'System' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
];

const STORAGE_KEY = 'wikitrace.theme';

function parseChoice(value: unknown): ThemeChoice {
  return value === 'light' || value === 'dark' ? value : 'system';
}

function storedChoice(): ThemeChoice {
  try {
    return parseChoice(localStorage.getItem(STORAGE_KEY));
  } catch {
    // Storage can be disabled; the system's theme is then the only one.
    return 'system';
  }
}

export const themeChoice = signal<ThemeChoice>('system');
const systemDark = signal(false);

/** The theme shown. */
export const theme = computed<Theme>(() =>
  themeChoice.value === 'system' ? (systemDark.value ? 'dark' : 'light') : themeChoice.value,
);

/** Keeps the owner's choice, for this page and the next ones. */
export function chooseTheme(choice: ThemeChoice): void {
  themeChoice.value = choice;
  try {
    if (choice === 'system') localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, choice);
  } catch {
    // Not kept, but applied to this page.
  }
}

/** Applies the theme to `<html>` now and whenever the choice or the system changes. */
export function startTheme(): void {
  themeChoice.value = storedChoice();
  const media = matchMedia('(prefers-color-scheme: dark)');
  systemDark.value = media.matches;
  media.addEventListener('change', (event) => {
    systemDark.value = event.matches;
  });
  // Another dashboard tab changed the choice.
  addEventListener('storage', (event) => {
    if (event.key === STORAGE_KEY) themeChoice.value = parseChoice(event.newValue);
  });
  effect(() => {
    document.documentElement.dataset['theme'] = theme.value;
  });
}
