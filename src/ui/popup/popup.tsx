// The toolbar popup (BRIEF.md section 11, PLAN.md task 6.3): what WikiTrace knows of the page in
// the current tab — whether it is recorded, its visits with their dates, its topic — and what the
// owner can do from there: save it to read later, see it in the graph, pause everything or its
// site, track a site that is not, open the dashboard.
//
// It describes the active tab of its window. Opened as a page, `popup.html?tab=<id>` describes
// that tab instead: that is how the end-to-end tests open it, and the page does nothing else with
// the parameter.

import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { pageTitle } from '../../core/navigation';
import { cleanTitle } from '../../core/visits';
import { topicName, type TopicChoice, type TopicReason } from '../../core/topics';
import { openArchive, type ArchiveDb } from '../../db/index';
import { pauseSite, saveSettings } from '../../db/settings';
import { addCustomSite } from '../../db/sites';
import { DEFAULT_STEPS, focusHash } from '../graph/focus-address';
import { startTheme } from '../theme';
import { addToReading, graphTopic, readPopup, type PopupRead } from './load';

const DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const DATE_TIME = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

const REASONS: Record<TopicReason, string> = {
  override: 'your choice',
  own: "from Wikipedia's topics",
  'same-subject': "from the subject's Wikipedia article",
  site: "from the site's own section",
  neighbours: 'from the pages it connects to',
  unsorted: 'nothing places it yet',
};

interface Tab {
  id: number;
  url: string | undefined;
  title: string | undefined;
}

interface Loaded {
  tab: Tab | null;
  read: PopupRead;
}

let connection: Promise<ArchiveDb> | undefined;

function archive(): Promise<ArchiveDb> {
  connection ??= openArchive({
    onClose: () => {
      connection = undefined;
    },
  });
  return connection;
}

async function currentTab(): Promise<Tab | null> {
  const asked = new URLSearchParams(location.search).get('tab');
  let tab: chrome.tabs.Tab | undefined;
  if (asked !== null && /^\d+$/.test(asked)) {
    tab = await chrome.tabs.get(Number(asked)).catch(() => undefined);
  } else {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  }
  if (tab?.id === undefined) return null;
  return { id: tab.id, url: tab.url ?? tab.pendingUrl, title: tab.title };
}

async function load(): Promise<Loaded> {
  const tab = await currentTab();
  return { tab, read: await readPopup(await archive(), tab?.url) };
}

function openInDashboard(hash = ''): void {
  void chrome.tabs.create({ url: chrome.runtime.getURL(`dashboard.html${hash}`) }).then(() => {
    window.close();
  });
}

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
}

function Time({ at, format }: { at: number; format: Intl.DateTimeFormat }) {
  return <time dateTime={new Date(at).toISOString()}>{format.format(at)}</time>;
}

function Topic({ topic }: { topic: TopicChoice | undefined }) {
  if (topic === undefined) return <span class="muted">Not known yet</span>;
  return (
    <>
      {topicName(topic.topic)} <span class="muted">· {REASONS[topic.reason]}</span>
    </>
  );
}

function Popup() {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [fallbackTopic, setFallbackTopic] = useState<TopicChoice | undefined>(undefined);
  const [busy, setBusy] = useState(false);

  const refresh = async (): Promise<void> => {
    try {
      setLoaded(await load());
    } catch (error) {
      setFailed(error instanceof Error ? error.message : String(error));
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  const page = loaded?.read.page ?? null;
  const pageKey = page?.key;
  const needsGraphTopic = page !== null && page.topic === undefined;
  useEffect(() => {
    if (pageKey === undefined || !needsGraphTopic) return;
    let alive = true;
    void archive()
      .then((db) => graphTopic(db, pageKey))
      .then((topic) => {
        if (alive) setFallbackTopic(topic);
      })
      .catch(() => {
        // The topic stays "not known yet": the rest of the popup does not depend on it.
      });
    return () => {
      alive = false;
    };
  }, [pageKey, needsGraphTopic]);

  // The moment the popup has shown what it read: the end-to-end budget is measured to it.
  useEffect(() => {
    if (loaded !== null || failed !== null) document.body.dataset['readyAt'] ??= String(Math.round(performance.now()));
  }, [loaded, failed]);

  const act = async (run: (db: ArchiveDb) => Promise<string | null>): Promise<void> => {
    setBusy(true);
    try {
      setNotice(await run(await archive()));
      await refresh();
    } catch (error) {
      setNotice(`That did not work: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const header = (
    <header class="popup-head">
      <span class="logo" aria-hidden="true">
        W
      </span>
      <h1>WikiTrace</h1>
      <button type="button" class="btn-secondary" onClick={() => { openInDashboard(); }}>
        Open the dashboard
      </button>
    </header>
  );

  if (failed !== null) {
    return (
      <div class="popup" data-state="error">
        {header}
        <p role="alert">The archive could not be read: {failed}</p>
      </div>
    );
  }
  if (loaded === null) {
    return (
      <div class="popup" data-state="loading" aria-busy="true">
        {header}
        <p class="muted">Reading the archive…</p>
      </div>
    );
  }

  const { tab, read } = loaded;
  const { state, tracking } = read;
  const paused = tracking.settings.paused;
  const pauseAll = (
    <button
      type="button"
      class="btn-secondary"
      disabled={busy}
      onClick={() => void act(async (db) => {
        await saveSettings(db, { paused: !paused });
        return paused ? 'Recording again.' : 'Paused: nothing is recorded until you resume.';
      })}
    >
      {paused ? 'Resume recording' : 'Pause everything'}
    </button>
  );

  let body;
  let kind: string;
  if (state.kind === 'browser') {
    kind = 'browser';
    body = (
      <section>
        <h2>Nothing to record here</h2>
        <p>
          This is a page of the browser. WikiTrace records the pages you read on Wikipedia, Treccani, Il Post and the
          sites you add.
        </p>
      </section>
    );
  } else if (state.kind === 'untracked') {
    kind = 'untracked';
    const host = state.host;
    const url = tab?.url;
    // Any web page can be saved to read later, recorded or not: it is kept under its address.
    const saveForLater = url !== undefined && (
      <div class="popup-actions">
        <button
          type="button"
          class="btn-secondary"
          disabled={busy || read.reading}
          onClick={() => void act(async (db) => {
            const added = await addToReading(db, { title: cleanTitle(tab?.title) ?? url, url }, Date.now(), tracking.custom);
            return added ? 'Saved to your reading list.' : 'It was in your reading list already.';
          })}
        >
          {read.reading ? 'In your reading list' : 'Add to reading list'}
        </button>
      </div>
    );
    body = (
      <section>
        <h2>This site is not tracked</h2>
        {host === null ? (
          <p>WikiTrace cannot record this address.</p>
        ) : (
          <>
            <p>
              Pages of <strong>{host}</strong> are not recorded. Track the site to record your visits to it from the next
              one on.
            </p>
            <div class="popup-actions">
              <button
                type="button"
                class="btn-primary"
                disabled={busy}
                onClick={() => void act(async (db) => {
                  const added = await addCustomSite(db, host);
                  return added === null ? 'This site cannot be tracked.' : `${added.host} is tracked: your next visit to it is recorded.`;
                })}
              >
                Track this site
              </button>
            </div>
          </>
        )}
        {saveForLater}
      </section>
    );
  } else {
    const site = state.site;
    const sitePaused = state.paused === 'site';
    // A page not in the archive yet is named by its tab, without the site's name after the title,
    // as live tracking would store it: this is also the title a reading-list entry is saved with.
    const title = page?.title ?? pageTitle(tab?.title, state.identity, tab?.url ?? state.identity.url) ?? state.identity.title;
    kind = page === null ? 'not-recorded' : page.visits > 1 ? 'revisit' : 'first';
    const topic = page?.topic ?? fallbackTopic;
    body = (
      <section>
        <h2 class="popup-title">{title}</h2>
        <p class="popup-status">
          {state.paused === 'all'
            ? 'Paused: nothing is recorded.'
            : state.paused === 'site'
              ? `${state.siteName} is paused: its pages are not recorded.`
              : page === null
                ? 'Not in the archive yet: your next visit to it is recorded.'
                : page.visits > 1
                  ? `You have read this before: ${plural(page.visits, 'visit', 'visits')}.`
                  : 'First visit: recorded.'}
        </p>
        {page !== null && (
          <>
            <dl class="popup-facts">
              <dt>Visits</dt>
              <dd>{page.visits.toLocaleString('en')}</dd>
              <dt>First</dt>
              <dd>
                <Time at={page.firstVisit} format={DATE} />
              </dd>
              {page.visits > 1 && (
                <>
                  <dt>Last</dt>
                  <dd>
                    <Time at={page.lastVisit} format={DATE} />
                  </dd>
                </>
              )}
              <dt>Topic</dt>
              <dd>
                <Topic topic={topic} />
              </dd>
            </dl>
            {page.recent.length > 1 && (
              <>
                <h3>Latest visits</h3>
                <ol class="popup-visits" aria-label="Latest visits">
                  {page.recent.map((time) => (
                    <li key={time}>
                      <Time at={time} format={DATE_TIME} />
                    </li>
                  ))}
                </ol>
              </>
            )}
          </>
        )}
        <div class="popup-actions">
          <button
            type="button"
            class="btn-primary"
            disabled={busy || read.reading}
            onClick={() => void act(async (db) => {
              const added = await addToReading(db, { key: page?.key ?? state.identity.key, title, url: page?.url ?? state.identity.url, topic }, Date.now(), tracking.custom);
              return added ? 'Saved to your reading list.' : 'It was in your reading list already.';
            })}
          >
            {read.reading ? 'In your reading list' : 'Add to reading list'}
          </button>
          {page?.kind === 'article' && (
            <button type="button" class="btn-secondary" onClick={() => { openInDashboard(focusHash({ subject: page.subject, steps: DEFAULT_STEPS })); }}>
              Show in graph
            </button>
          )}
        </div>
        <div class="popup-actions">
          <button
            type="button"
            class="btn-secondary"
            disabled={busy}
            onClick={() => void act(async (db) => {
              await pauseSite(db, site, !sitePaused);
              return sitePaused ? `${state.siteName} is recorded again.` : `${state.siteName} is paused.`;
            })}
          >
            {sitePaused ? `Resume ${state.siteName}` : `Pause ${state.siteName}`}
          </button>
        </div>
      </section>
    );
  }

  return (
    <div class="popup" data-state={kind}>
      {header}
      {body}
      <footer class="popup-foot">
        {pauseAll}
        {/* Always in the page, so that a screen reader announces what an action did. */}
        <p class="popup-notice" role="status">
          {notice}
        </p>
      </footer>
    </div>
  );
}

startTheme();
const root = document.getElementById('app');
if (root) render(<Popup />, root);
