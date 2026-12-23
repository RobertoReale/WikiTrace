// The dashboard's shell: the header with the archive's counts and the theme, the status line of
// online lookups, the notice of sites the browser blocks, the reminder to back up when it is due, the tabs, the view of the current tab
// inside its own error boundary, toasts and the confirm dialog.

import { render } from 'preact';
import { Boundary } from './boundary';
import { ConfirmDialog } from './confirm';
import { COUNT_STORES, countBySite } from './counts';
import { useArchive } from './archive';
import { HostAccess } from './host-access';
import { Lookups } from './lookups';
import { currentTab, hrefOf, TABS } from './router';
import { BackupReminder } from './settings/backup';
import { chooseTheme, THEME_CHOICES, themeChoice, type ThemeChoice } from './theme';
import { Toasts } from './toasts';
import { VIEWS, type Views } from './views';

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
}

function Counts() {
  const counts = useArchive(COUNT_STORES, countBySite);
  if (!counts.ready) return <p class="counts muted">Reading the archive…</p>;
  if (counts.value.length === 0) {
    return (
      <p class="counts muted">
        Nothing recorded yet: read a page on Wikipedia, Treccani or Il Post and it appears here.
      </p>
    );
  }
  return (
    <ul class="counts" aria-label="Pages and visits per site">
      {counts.value.map((count) => (
        <li key={count.site}>
          <span class="counts-site">{count.name}</span> {plural(count.pages, 'page', 'pages')} ·{' '}
          {plural(count.visits, 'visit', 'visits')}
        </li>
      ))}
    </ul>
  );
}

function ThemePicker() {
  return (
    <label class="theme-picker">
      Theme{' '}
      <select
        value={themeChoice.value}
        onChange={(event) => { chooseTheme(event.currentTarget.value as ThemeChoice); }}
      >
        {THEME_CHOICES.map((choice) => (
          <option key={choice.id} value={choice.id}>
            {choice.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function App({ views }: { views: Views }) {
  const tab = currentTab.value;
  const label = TABS.find((t) => t.id === tab)?.label ?? tab;
  const View = views[tab];
  return (
    <div class="app">
      <header class="topbar">
        <div class="logo" aria-hidden="true">
          W
        </div>
        <h1>WikiTrace 2</h1>
        <span class="version muted" id="version">
          {chrome.runtime.getManifest().version}
        </span>
        <Boundary name="The archive's counts">
          <Counts />
        </Boundary>
        <ThemePicker />
      </header>
      <Boundary name="Online lookups">
        <Lookups />
      </Boundary>
      <Boundary name="The site access notice">
        <HostAccess />
      </Boundary>
      <Boundary name="The backup reminder">
        <BackupReminder />
      </Boundary>
      <nav class="tabs" aria-label="Views">
        {TABS.map((t) => (
          <a key={t.id} class="tab" href={hrefOf(t.id)} aria-current={t.id === tab ? 'page' : undefined}>
            {t.label}
          </a>
        ))}
      </nav>
      <main class="view" aria-labelledby="view-title">
        <h2 id="view-title" class="view-title">
          {label}
        </h2>
        {/* Keyed by tab: a view that failed starts afresh when its tab is opened again. */}
        <Boundary key={tab} name={label}>
          <View />
        </Boundary>
      </main>
      <Toasts />
      <ConfirmDialog />
    </div>
  );
}

/** Renders the dashboard into `root`. Tests pass views of their own. */
export function mountDashboard(root: Element, views: Views = VIEWS): void {
  render(<App views={views} />, root);
}
