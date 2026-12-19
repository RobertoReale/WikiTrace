// The Import tab: Chrome's history, previewed site by site before anything is written, imported
// with progress and Cancel, then a report (BRIEF.md section 7.2).

import { DEFAULT_SITES } from '../../core/sites';
import type { SiteSummary } from '../../import/history';
import { archive } from '../archive';
import { createImportFlow, type ImportFlow, type ImportState } from './flow';

let shared: ImportFlow | undefined;

/** The dashboard's one flow, so an import outlives its view being closed and opened again. */
function dashboardFlow(): ImportFlow {
  shared ??= createImportFlow({ history: () => chrome.history, archive });
  return shared;
}

const number = (n: number): string => n.toLocaleString('en');

function plural(n: number, one: string, many: string): string {
  return `${number(n)} ${n === 1 ? one : many}`;
}

/** As the interface names a site: the registry's name, or a custom site's host. */
export function siteName(site: string): string {
  return DEFAULT_SITES.find((known) => known.id === site)?.name ?? site;
}

function Day({ time }: { time: number }) {
  const date = new Date(time);
  return (
    <time dateTime={date.toISOString()}>
      {date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}
    </time>
  );
}

function Intro() {
  return (
    <div class="import-intro">
      <p>
        WikiTrace can bring in the pages of Wikipedia, Treccani and Il Post that Chrome remembers. A scan shows what
        it would add, site by site, before anything is written.
      </p>
      <p class="muted">Chrome keeps only about 90 days of history; Google Takeout reaches further back.</p>
    </div>
  );
}

function Preview({ flow, sites, chosen, locked }: { flow: ImportFlow; sites: readonly SiteSummary[]; chosen: readonly string[]; locked: boolean }) {
  return (
    <table class="import-table">
      <caption>What Chrome's history holds, site by site</caption>
      <thead>
        <tr>
          <th scope="col">Site</th>
          <th scope="col">Pages</th>
          <th scope="col">Visits</th>
          <th scope="col">First visit</th>
          <th scope="col">Last visit</th>
          <th scope="col">New</th>
          <th scope="col">Already known</th>
        </tr>
      </thead>
      <tbody>
        {sites.map((site) => (
          <tr key={site.site} data-site={site.site}>
            <th scope="row">
              <label>
                <input
                  type="checkbox"
                  checked={chosen.includes(site.site)}
                  disabled={locked}
                  onChange={(event) => { flow.choose(site.site, event.currentTarget.checked); }}
                />{' '}
                {siteName(site.site)}
              </label>
            </th>
            <td>{number(site.pages)}</td>
            <td>{number(site.visits)}</td>
            <td>
              <Day time={site.first} />
            </td>
            <td>
              <Day time={site.last} />
            </td>
            <td>{number(site.added)}</td>
            <td>{number(site.known)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Report({ state, flow }: { state: Extract<ImportState, { step: 'done' }>; flow: ImportFlow }) {
  const { report } = state;
  return (
    <section class="import-report" aria-labelledby="import-report-title">
      <h3 id="import-report-title">{report.cancelled ? 'Import cancelled' : 'Import complete'}</h3>
      <ul>
        <li>Added: {plural(report.added, 'visit', 'visits')}</li>
        <li>Already there: {plural(report.known, 'visit', 'visits')}</li>
        <li>Skipped because removed: {plural(report.skipped, 'visit', 'visits')}</li>
        {report.invalid > 0 && <li>Not readable: {plural(report.invalid, 'visit', 'visits')}</li>}
      </ul>
      {report.cancelled && (
        <p>What was written stays in the archive. Scan again and import to complete it.</p>
      )}
      <div class="import-actions">
        <button type="button" class="btn-secondary" onClick={() => { flow.reset(); }}>
          Done
        </button>
      </div>
    </section>
  );
}

/** The Import tab. */
export function ImportView() {
  const flow = dashboardFlow();
  const state = flow.state.value;
  return (
    <div class="import">
      <Intro />
      {state.step === 'idle' && (
        <div class="import-actions">
          <button type="button" class="btn-primary" onClick={() => { void flow.startScan(); }}>
            Scan Chrome's history
          </button>
        </div>
      )}
      {state.step === 'scanning' && (
        <div class="import-actions" role="status">
          <span>Reading Chrome's history…</span>
          <button type="button" class="btn-secondary" onClick={() => { flow.cancel(); }}>
            Cancel
          </button>
        </div>
      )}
      {state.step === 'preview' && state.scan.sites.length === 0 && (
        <div class="import-actions">
          <p role="status">Chrome's history holds no page of the sites WikiTrace follows.</p>
          <button type="button" class="btn-secondary" onClick={() => { void flow.startScan(); }}>
            Scan again
          </button>
        </div>
      )}
      {state.step === 'preview' && state.scan.sites.length > 0 && (
        <>
          <Preview flow={flow} sites={state.scan.sites} chosen={state.chosen} locked={false} />
          <div class="import-actions">
            <button
              type="button"
              class="btn-primary"
              disabled={state.chosen.length === 0}
              onClick={() => { void flow.startImport(); }}
            >
              Import the chosen sites
            </button>
            <button type="button" class="btn-secondary" onClick={() => { void flow.startScan(); }}>
              Scan again
            </button>
          </div>
        </>
      )}
      {state.step === 'importing' && (
        <>
          <Preview flow={flow} sites={state.scan.sites} chosen={state.chosen} locked />
          <div class="import-actions import-progress">
            <progress max={Math.max(1, state.progress.total)} value={state.progress.done} aria-label="Import progress" />
            <span role="status">
              {state.cancelling
                ? 'Cancelling after the visits being written…'
                : `${number(state.progress.done)} of ${plural(state.progress.total, 'visit', 'visits')}`}
            </span>
            <button type="button" class="btn-secondary" disabled={state.cancelling} onClick={() => { flow.cancel(); }}>
              Cancel
            </button>
          </div>
        </>
      )}
      {state.step === 'done' && <Report state={state} flow={flow} />}
      {state.step === 'failed' && (
        <div class="import-failed" role="alert">
          <p>The import stopped: {state.message}</p>
          <p>What was written stays in the archive; scanning again and importing completes it.</p>
          <button type="button" class="btn-secondary" onClick={() => { flow.reset(); }}>
            Start again
          </button>
        </div>
      )}
    </div>
  );
}
