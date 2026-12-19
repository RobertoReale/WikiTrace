// The Import tab: Chrome's history or a Google Takeout file, previewed site by site before
// anything is written, imported with progress and Cancel, then a report (BRIEF.md sections 7.2
// and 7.3).

import { DEFAULT_SITES } from '../../core/sites';
import type { SiteSummary } from '../../import/history';
import type { TakeoutScan } from '../../import/takeout';
import { archive } from '../archive';
import { createImportFlow, isTakeout, type ImportFlow, type ImportState } from './flow';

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

const megabytes = (bytes: number): string => `${(bytes / (1024 * 1024)).toLocaleString('en', { maximumFractionDigits: 1 })} MB`;

/** How to make the export, and the file to choose. */
function Takeout({ flow }: { flow: ImportFlow }) {
  return (
    <section class="import-takeout" aria-labelledby="import-takeout-title">
      <h3 id="import-takeout-title">Older history from Google Takeout</h3>
      <ol>
        <li>
          Open{' '}
          <a href="https://takeout.google.com/" target="_blank" rel="noreferrer">
            takeout.google.com
          </a>
          , click “Deselect all”, then tick Chrome.
        </li>
        <li>
          Click “All Chrome data included”, click “Deselect all” there, tick History and click OK. If a format is offered
          for the history, choose JSON.
        </li>
        <li>Click “Next step”, then “Create export”. Google sends a link when the export is ready.</li>
        <li>Download the .zip file and unzip it.</li>
        <li>
          Choose <code>Takeout/Chrome/History.json</code> below (older exports call it <code>BrowserHistory.json</code>).
          It is read here, on this computer, and nothing is written before you choose the sites.
        </li>
      </ol>
      <label class="import-file">
        Takeout file{' '}
        <input
          type="file"
          accept=".json,application/json"
          onChange={(event) => {
            const input = event.currentTarget;
            const file = input.files?.[0];
            // Cleared, so choosing the same file again reads it again.
            input.value = '';
            if (file !== undefined) void flow.startTakeout(file);
          }}
        />
      </label>
    </section>
  );
}

/** What the reader made of a Takeout file, beyond the visits in the table. */
function TakeoutNotes({ scan }: { scan: TakeoutScan }) {
  const { file } = scan;
  return (
    <ul class="import-notes" aria-label="What the file holds">
      <li>
        {plural(file.entries, 'entry', 'entries')} in the file, {number(scan.other)} of other sites.
      </li>
      {scan.repeats > 0 && <li>{plural(scan.repeats, 'entry is', 'entries are')} no visit (reloads, frames, steps back, section jumps) and left out.</li>}
      {file.broken > 0 && (
        <li>
          {plural(file.broken, 'entry', 'entries')} could not be read: no address, or no valid time. An encrypted history
          gives entries Takeout cannot export.
        </li>
      )}
      {file.ignored.map((list) => (
        <li key={list.name}>
          The list “{list.name}” ({plural(list.entries, 'entry', 'entries')}) is not history and was left out.
        </li>
      ))}
      {!file.complete && (
        <li>
          The reading stopped before the end of the file ({file.problem}). The entries before that point are shown; the
          rest could not be read.
        </li>
      )}
    </ul>
  );
}

function Preview({ flow, sites, chosen, locked, source }: { flow: ImportFlow; sites: readonly SiteSummary[]; chosen: readonly string[]; locked: boolean; source: string }) {
  return (
    <table class="import-table">
      <caption>What {source} holds, site by site</caption>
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

function sourceName(scanned: Parameters<typeof isTakeout>[0]): string {
  return isTakeout(scanned) ? 'the Takeout file' : "Chrome's history";
}

/** Scans Chrome's history again, or goes back to choose another Takeout file. */
function AgainButton({ flow, takeout }: { flow: ImportFlow; takeout: boolean }) {
  return takeout ? (
    <button type="button" class="btn-secondary" onClick={() => { flow.reset(); }}>
      Choose another file
    </button>
  ) : (
    <button type="button" class="btn-secondary" onClick={() => { void flow.startScan(); }}>
      Scan again
    </button>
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
        <>
          <div class="import-actions">
            <button type="button" class="btn-primary" onClick={() => { void flow.startScan(); }}>
              Scan Chrome's history
            </button>
          </div>
          <Takeout flow={flow} />
        </>
      )}
      {state.step === 'scanning' && (
        <div class="import-actions" role="status">
          <span>Reading Chrome's history…</span>
          <button type="button" class="btn-secondary" onClick={() => { flow.cancel(); }}>
            Cancel
          </button>
        </div>
      )}
      {state.step === 'reading' && (
        <div class="import-actions import-progress">
          <progress max={Math.max(1, state.total)} value={state.bytes} aria-label="Reading progress" />
          <span role="status">
            Reading {state.name}: {megabytes(state.bytes)} of {megabytes(state.total)}…
          </span>
          <button type="button" class="btn-secondary" onClick={() => { flow.cancel(); }}>
            Cancel
          </button>
        </div>
      )}
      {state.step === 'preview' && isTakeout(state.scan) && <TakeoutNotes scan={state.scan} />}
      {state.step === 'preview' && state.scan.sites.length === 0 && (
        <div class="import-actions">
          <p role="status">
            {isTakeout(state.scan) ? 'The file' : "Chrome's history"} holds no page of the sites WikiTrace follows.
          </p>
          <AgainButton flow={flow} takeout={isTakeout(state.scan)} />
        </div>
      )}
      {state.step === 'preview' && state.scan.sites.length > 0 && (
        <>
          <Preview flow={flow} sites={state.scan.sites} chosen={state.chosen} locked={false} source={sourceName(state.scan)} />
          <div class="import-actions">
            <button
              type="button"
              class="btn-primary"
              disabled={state.chosen.length === 0}
              onClick={() => { void flow.startImport(); }}
            >
              Import the chosen sites
            </button>
            <AgainButton flow={flow} takeout={isTakeout(state.scan)} />
          </div>
        </>
      )}
      {state.step === 'importing' && (
        <>
          <Preview flow={flow} sites={state.scan.sites} chosen={state.chosen} locked source={sourceName(state.scan)} />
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
      {state.step === 'refused' && (
        <div class="import-failed" role="alert">
          <p>
            {state.name}: {state.message}
          </p>
          <button type="button" class="btn-secondary" onClick={() => { flow.reset(); }}>
            Choose another file
          </button>
        </div>
      )}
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
