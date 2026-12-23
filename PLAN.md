# PLAN.md — WikiTrace 2

Written 2026-12-18. `BRIEF.md` is the specification: *what* each part does, and the facts
measured before this plan was written. This file is the order of the work. Each task names the
BRIEF section to read; read that section, not the whole file.

## 0. Why this plan exists

WikiTrace 1.4 proves the idea and breaks at scale: one storage value rewritten on every visit,
a graph that simulates on the page's thread, edges that mean "saved after", and no way to bring
in the past. BRIEF.md section 2 lists the defects. This is a rebuild next to the old code, not
a refactor of it: v1 stays untouched and usable until the last task.

The order: tools and an offline test bench first, because every later claim is checked there;
then the archive; then getting visits in, which is useful alone; then what the pages are about;
then the graph as pure computation; then the graph on screen; then the rest of the app; then the
switch.

## 1. How this plan is executed

The subsections of this chapter are unnumbered on purpose: phasekit reads every
`### <n>.<m>` heading as a task.

### The gates

Run from the repository root. Task 0.1 creates all of them except the plan lint.

| Gate | Command | Green means |
|---|---|---|
| plan lint | `phasekit lint` | 0 errors |
| types | `npm run typecheck` | 0 errors |
| lint | `npm run lint` | 0 errors, 0 warnings |
| unit tests | `npm test` | 0 failed |
| build | `npm run build` | exit 0, `build/chrome` and `build/firefox` written |
| end to end | `npm run e2e` | 0 failed |

`npm run e2e` tests what is in `build/chrome`, so it runs after the build.

### Rules of engagement

1. **One task, one commit.** Conventional Commit message that says why. Never a
   `Co-authored-by` line or any attribution to Claude or another AI.
2. **Gates green before every commit.**
3. **Documentation the change invalidates is updated in the same commit.**
4. **Dependencies:** only those listed in BRIEF.md section 4.
5. **Do not stop to ask about technical choices.** Decide, write one line in
   `docs/decisions.md` (date, task, decision, why) and finish. If a premise here is false, do
   what the task is for, record the deviation, and correct this plan in the same commit. Stop
   only when going on would break an invariant of section 2.
6. **Tick the ledger only for work that is in the commit.**
7. **v1 is frozen** until task 7.4: `manifest.json`, `background.js`, `content.js`,
   `dashboard/`, `popup/`, `lib/`, `icons/`, `dist/`. The owner's browser may be running it
   from this folder. Copy from it; do not edit, move or delete it.
8. **Never push, tag, release or publish.**

### Session protocol

One target per session. It starts by checking that the previous target landed, and ends with a
report of what was committed.

## 2. Invariants

Each gets a test, named so that removing the behaviour fails the test.

1. **No visit is lost or counted twice.** Importing the same source again, or after live
   tracking saw the same visits, changes nothing. Why: the archive outlives Chrome's 90 days
   and cannot be rebuilt.
2. **The language is part of a page's identity.** Why: v1 merged the Italian and English "Roma".
   Two languages meet only as one *subject*, through Wikidata.
3. **Nothing that matters lives only in the service worker's memory.** Why: the browser stops it
   when idle; v1 lost its category queue that way.
4. **No layout, clustering or edge building on the main thread.** Why: 10,000 nodes take about
   21 s to lay out (BRIEF.md section 3).
5. **Every edge can say why it exists.** Why: v1's chronological edges looked like meaning and
   were not.
6. **The same archive gives the same graph.** Why: a map that reshuffles cannot be learnt.
7. **The owner's word wins and lasts:** topic overrides, cluster names and removals survive
   re-enrichment, rebuilds, imports and sync.
8. **The archive never leaves the browser in clear.** Requests carry only what BRIEF.md section
   14 lists. Why: it is a browsing history.
9. **Remote servers are throttled, and only visited pages are fetched.** Why: Wikimedia
   answered 429 to a short burst during the probes, and a ban would hit the owner's own
   reading.
10. **Tests never touch the network or a real browser profile, and fixtures are invented.**
    Why: a real history in git cannot be taken back.
11. **Text from pages is never inserted as HTML.** Why: titles are written by strangers.

## 3. Choices already made for the owner

Made while writing this plan, so the run does not stop on them. Any can be changed before the
task that uses it.

| # | Choice | Used in |
|---|---|---|
| D1 | Rebuilt in this repository, under `src/`; v1 removed only at the end | 7.4 |
| D2 | v1's "save on scroll" and "manual" modes are dropped; tracking can be paused | 2.1 |
| D3 | All pages of the three sites are recorded; the graph shows articles only | 1.1 |
| D4 | The same subject across sites and languages is one node | 4.1 |
| D5 | Lookups on Wikimedia, Treccani and Il Post are on by default, one switch turns them off | 3.1, 6.5 |
| D6 | Sync is always encrypted with a passphrase; forgetting it means starting a new Gist from a device that still has the archive | 6.6 |
| D7 | Interface in English, like v1 | all |
| D8 | Chrome first; Firefox is built and linted, with a manual check | 7.2 |

**Pauses for the owner** (`pauseAfter` in `phasekit.json`): after 2.7, to import the real
history; after 5.6, to look at the graph of it; after 7.3, to export v1's data before v1 is
removed.

## 4. PHASE 0 — Foundation

### 0.1 — Toolchain, gates and an empty extension

**Problem.** The repository has no `package.json`, no build, no tests and no lint. `dist/` holds
hand-made zips. Nothing can be verified.

**Change.** BRIEF.md section 4. Create `package.json` (private, `type: module`) with a committed
lock file, strict `tsconfig.json`, an ESLint config covering only `src/`, `tests/` and
`scripts/`, Vitest and Playwright configs, and `scripts/build.mjs`, which uses esbuild to write
`build/chrome/` and `build/firefox/` from one source manifest with per-browser differences.
Version 2.0.0. The extension has a service worker, a dashboard page that says "WikiTrace 2" and
v1's icons, copied to `src/`. Give the Chrome manifest a fixed `key`: generate an RSA pair,
commit only the public key, delete the private one. Add `npm run preview`, which builds and then
copies `build/chrome/` to `preview/chrome/`: the owner loads that copy, because the gates rewrite
`build/` all the time and no gate or test may touch `preview/`. Install Playwright's Chromium with
`npx playwright install chromium`. Add one end-to-end test that loads `build/chrome` and opens
the dashboard, and one unit test. Extend `.gitignore` if needed (it already
lists `node_modules/`, `build/`, `preview/` and the test output). Start `docs/decisions.md`. Add a
"Developing version 2" section to the README.

**Blast radius.** New files, `.gitignore`, `README.md`. No v1 file. Permissions start empty and
each later task adds the ones it needs, from BRIEF.md section 14.

**Done when.** After `npm ci`, all six gates pass from a clean checkout;
`git diff main --stat` lists no v1 file; two builds give the same extension id in the
end-to-end test.

### 0.2 — Offline end-to-end bench

**Problem.** The product depends on four live sites and on the browser's history. Tests against
the real ones would be slow, rate-limited (HTTP 429, BRIEF.md section 3) and not repeatable.

**Change.** BRIEF.md sections 3 ("Tests") and 15. Build `tests/e2e/harness.ts`: a local HTTPS
server with a certificate generated at test time, Chromium started on a temporary profile with
`--host-resolver-rules` and `--ignore-certificate-errors`, and a fixture site for each host:
Wikipedia pages (it and en) with links among them, `api.php` answering the queries of BRIEF.md
section 8 including `continue`, Wikidata sitelinks, the per-page topic model, Treccani entries
and Il Post articles with a `__NEXT_DATA__` of the real structure. The server logs each request
with its time and host, can be told to answer 429 with `Retry-After`, and fails the test on an
unknown host or path. All content is invented.

**Blast radius.** `tests/` only.

**Done when.** An end-to-end test opens `https://it.wikipedia.org/wiki/…` from the fixture,
follows a link, and fetches `api.php` from the extension's service worker, all served locally;
another shows that a request to an unlisted host fails the test.

### 0.3 — Synthetic archives of any size

**Problem.** The budgets of BRIEF.md section 12 are about 10,000 subjects. Without a generator
each task would invent its own small, unrealistic data.

**Change.** Write `tests/fixtures/archive.ts`: from a seed and a size, a deterministic archive
in the shape of BRIEF.md section 5 (pages on the three sites, visits in sessions over two years,
facts with links, topics, tags and `qid`s shared across sites). It must be realistic where it
matters: themed communities, a few hubs linked from everywhere, 5 % of pages with no facts, some
pages with no connections. Presets: `small` (200), `medium` (2,000), `large` (10,000 subjects
giving at least 60,000 candidate edges), `history` (20,000 history entries, 5,000 on our sites).

**Blast radius.** `tests/fixtures/` only. Types come from `src/core/types.ts`, created here from
BRIEF.md section 5.

**Done when.** Unit tests show that the same seed gives identical output, that `large` is
generated in under 5 s, and that the properties above hold.

## 5. PHASE 1 — The archive

### 1.1 — Canonical keys and the site registry

**Problem.** v1 identifies a page by its slug alone, so two languages collapse, and its
`normalizeUrl` drops every query string, so custom pages do too. Reference: `extractSlug`,
`normalizeUrl`, `WIKI_NS_PREFIXES`.

**Change.** BRIEF.md section 6. `src/core/sites.ts` (the registry: the three default sites and
custom ones) and `src/core/keys.ts` (URL → `{key, site, kind, lang, title, url}` or null). Pure
functions that never throw, whatever the input.

**Blast radius.** New files.

**Done when.** A table-driven unit test covers every rule of section 6 with at least 60 URLs,
including: `it` and `en` "Roma" differ; mobile, `index.php?title=` and `#section` forms agree;
malformed percent-encoding; Treccani case folding, works in `_(…)`, category listings; Il Post
blog prefixes, home and tag pages; custom pages differing by `?id=`.

### 1.2 — Database

**Problem.** v1 keeps all pages in one value and rewrites it on every visit. Reference:
`storageMutex`, `storageSet`.

**Change.** BRIEF.md section 5. `src/db/schema.ts` and `src/db/index.ts` with `idb`: every
store and the indexes the queries need (pages by site and last visit, visits by time and by
page, jobs by state and time), numbered migrations, and clean behaviour when another tab holds
an older version open (it closes and asks to reload) or when the quota is exceeded (a typed
error).

**Blast radius.** New files.

**Done when.** Unit tests on `fake-indexeddb` cover each store, a migration from version 1 to a
test version 2 that keeps the data, and the blocked-upgrade case.

### 1.3 — One way in: `recordVisits`

**Problem.** v1 has five code paths that add pages, each with its own duplicate check, and one
of them skips the lock. Reference: `IMPORT_PAGES`, `ADD_URLS`, `saveCustomPage`.

**Change.** BRIEF.md sections 4 and 5. `src/core/visits.ts` (pure: decide what a batch of
`VisitInput` changes) and `src/db/record.ts` (apply it in one transaction): the 2-second rule,
the visit with `from` wins, counts derived, removed pages stay removed, aliases resolved, a
better title replaces a worse one. Also `removePage` with undo, and `mergePages(alias, key)`,
which moves visits, overrides and reading-list entries, for redirects. Return counts of added,
known and skipped.

**Blast radius.** New files. Every later writer of visits uses this.

**Done when.** Unit tests include property tests, with a seeded random generator, that: the same
batch twice changes nothing; any split or order of batches gives the same archive. On the
`large` archive one visit is recorded within the budget of BRIEF.md section 12 in the end-to-end
bench. (`large` has about 29,000 visits; the bench repeats them years earlier to reach the
budget's 100,000.)

## 6. PHASE 2 — Getting visits in

### 2.1 — Live tracking

**Problem.** v1 listens to `onCompleted`, keeps tab state in memory and loses the origin of
links opened in a new tab when the content script is not ready. Reference: `handleNavCompleted`,
`tabStateMap`, `getReferrerId`.

**Change.** BRIEF.md section 7.1, in `src/background/tracking.ts`. Register listeners at the top
level of the service worker. No content script. Respect the global pause and the per-site
switch.

**Blast radius.** The service worker and the manifest (`webNavigation`, `tabs`, `storage`,
`unlimitedStorage`).

**Done when.** End-to-end tests on the bench show: link in the same tab and Ctrl+click both
record the right `from`; reload and back add no visit; a `pushState` navigation is recorded with
its origin; a section jump is not; tracking still works, origin included, after the service
worker is stopped mid-session; nothing is recorded while paused.

### 2.2 — Dashboard shell

**Problem.** v1's dashboard is one 1,560-line script with state in globals.

**Change.** BRIEF.md section 11. Preact and signals in `src/ui/`: tabs with the address in the
hash, so Back works, theme following the system with an override, toasts, a confirm dialog, an
error boundary per view, and empty states. Design tokens as CSS variables for both themes,
starting from v1's look. Tabs not built yet say so and are removed from this list by the task
that builds them. Pages read the database directly; changes are announced on a
`BroadcastChannel`, so an open dashboard updates itself. Show a simple count of pages and visits
per site. Reference: `dashboard/dashboard.css`.

**Blast radius.** `src/ui/`.

**Done when.** End-to-end tests: each tab opens by click and by address; a view that throws
shows its message while the others work; the count updates by itself after a live visit; text
contrast is at least 4.5:1 in both themes, computed from the tokens in a unit test.

### 2.3 — Chrome history: the engine

**Problem.** v1 cannot see anything from before it was installed.

**Change.** BRIEF.md sections 3 and 7.2. `src/import/history.ts`: `scan()` gives the preview
without writing, `run()` imports the chosen sites with progress and an `AbortSignal`. Build the
map from `visitId` to page over all scanned visits before resolving `referringVisitId`.

**Blast radius.** New file; the manifest gains `history`.

**Done when.** Unit tests with a fake `chrome.history` cover same-tab origin, the `"0"` origin
of new tabs, subframe and reload transitions, hash entries, and visits from other devices. An
end-to-end test browses the fixture sites with tracking paused, imports, and finds the same
pages and origins; a second import adds 0; importing over visits already tracked live adds 0.

### 2.4 — The Import page

**Problem.** An import of a browsing history must be seen before it is written, and must be
possible to stop.

**Change.** BRIEF.md section 7.2. The Import tab: scan, preview table per site (pages, visits,
first and last date, already known), choice of sites, progress, Cancel, final report. Explain in
one sentence that Chrome keeps about 90 days and that Takeout reaches further. On first run, the
dashboard opens here.

**Blast radius.** `src/ui/import/`.

**Done when.** End-to-end tests: full flow; cancelling halfway leaves a consistent archive and a
second run completes it; the `history` preset (20,000 entries added through
`chrome.history.addUrl`) imports within the budget of BRIEF.md section 12.

### 2.5 — Google Takeout

**Problem.** Chrome's own history stops at about 90 days; the owner wants every page.

**Change.** BRIEF.md section 7.3. `src/import/takeout.ts` in a worker, streaming the file through
an incremental JSON reader written for this shape (no dependency); same preview and report as
2.4. Add short instructions on the Import page for making the export, choosing JSON and
unzipping it. The shape is not verified on a recent export, so the reader is tolerant and says
what it could not read. If the owner has put a real file in `data/takeout/` (git-ignored), run
the reader on it with a script that prints **only counts and field names**, and correct
BRIEF.md section 7.3 from what it shows; if not, say so in the report.

**Blast radius.** `src/import/`, the Import page, `.gitignore` (`data/`).

**Done when.** Unit tests: both file names, a UTF-8 BOM, chunk boundaries inside strings, escapes
and multi-byte characters, unknown extra keys, broken entries counted, a file that is not
Takeout refused with a clear message. A generated 200 MB file is read with peak heap below
300 MB, in a script run once and recorded in `docs/decisions.md`, not in the gates.

### 2.6 — v1's data

**Problem.** The owner has an archive in v1, and an unpacked v2 cannot see its storage (BRIEF.md
section 7.4).

**Change.** `src/import/v1.ts`: the JSON that v1's Export button writes, including the older form
that is a bare array, and the in-place migration from `chrome.storage.local` on update, run once
and deleting nothing. v1's pages with the same slug in two languages cannot be told apart
afterwards; take the URL as the truth. Reference: `IMPORT_CSITE`, `exportGraph`,
`dashboard/dashboard.js`.

**Blast radius.** `src/import/`, the Import page, the service worker's `onInstalled`.

**Done when.** Unit tests on an invented v1 export: pages, origins, overrides, reading list,
custom sites and counts arrive, twice is the same as once, a broken file changes nothing. An
end-to-end test seeds v1-shaped storage and sees it migrated and still there.

### 2.7 — Automatic top-up

**Problem.** Visits made while the extension was off or broken, or on a synced phone, are only in
Chrome's history, which forgets them after about 90 days.

**Change.** BRIEF.md section 7.2, last point. At browser start and once a day through
`chrome.alarms`, run 2.3 from the last cursor minus one day of overlap, in slices the service
worker can finish. It starts only after the owner's first manual import, and can be turned off.
The Import page shows when it last ran and what it added.

**Blast radius.** The service worker, the Import page; the manifest gains `alarms`.

**Done when.** End-to-end test: visits made while paused are brought in by a triggered top-up,
exactly once; a stop of the service worker in the middle of a top-up is recovered by the next.

## 7. PHASE 3 — What the pages are about

### 3.1 — The enrichment queue

**Problem.** v1's queue is an array in memory. Reference: `apiQueue`, `processNext`.

**Change.** BRIEF.md section 8, "Manners" and queue. `src/background/queue.ts`: jobs in the
database, one request at a time per host, spacing, `Retry-After`, backoff, slices, alarms, a
version per step, newest visits first. `src/enrich/http.ts` is the only place that calls
`fetch` for enrichment, with an allow-list of hosts. The switch "look pages up online" stops it
at once. The dashboard shows how many are waiting, and failures with a Retry.

**Blast radius.** The service worker, a status line in the dashboard.

**Done when.** Unit tests with a fake clock cover spacing, 429 with and without `Retry-After`,
attempts, and resuming. An end-to-end test stops the service worker in the middle of 200 jobs:
all complete, none runs twice after succeeding, and the server's log shows no two requests to
one host closer than its limit. A unit test fails if `fetch(` appears in `src/` outside the
listed files.

### 3.2 — Wikipedia: identity and raw topics

**Problem.** v1 asks for one title per request and filters category names with regular
expressions. Reference: `fetchCategoriesFromAPI`, `NOISE_RE`.

**Change.** BRIEF.md sections 3 and 8, `wiki-meta`. `src/enrich/wikipedia.ts`: batches of 50 per
language, follow `normalized`, `redirects` and `continue`, parse topics from `weighted_tags`,
store redirects as hashes. A redirect becomes an alias and the pages merge through
`mergePages`. A namespace other than 0 turns the page into `other`; a missing title is recorded
as missing and not retried.

**Blast radius.** `src/enrich/`.

**Done when.** Unit tests on invented replies cover each case, plus a reply without `cirrusdoc`,
which must not fail the batch. End to end: visiting a redirect and its target ends as one page
with both visits.

### 3.3 — Wikipedia: links between visited pages

**Problem.** The links inside the articles are the most meaningful connection available, and v1
does not have them.

**Change.** BRIEF.md sections 5 and 8, `wiki-links`. Fetch with `continue` across calls, saving
the position so that a long article survives a restart. `src/core/hash.ts` (written by 3.2 for
`titleHashes`): a 53-bit hash of the normalised title with its language. A link matches a page when its hash is among the page's
`titleHashes`, which include the redirects into it.

**Blast radius.** `src/enrich/wikipedia.ts`, `facts`.

**Done when.** Unit tests: no collision over 2 million generated titles; a link written through a
redirect matches its target; the same title in two languages does not match. End to end: an
article whose links need three calls is complete after a service-worker stop between them.

### 3.4 — Treccani and Il Post

**Problem.** These two sites are half of the goal, and v1 knows nothing about their content.

**Change.** BRIEF.md sections 3 and 8. `src/enrich/nextdata.ts` extracts `__NEXT_DATA__` from HTML
text (the service worker has no DOM parser), then `treccani.ts` and `ilpost.ts` read it
defensively: every field may be missing. When a tab is open on the page, read it there with a
small content script limited to the two hosts, after checking it belongs to the current URL.
Links between Treccani entries are stored like Wikipedia's.

**Blast radius.** `src/enrich/`; the manifest gains the content script (the host permissions came
with 3.1, see `docs/decisions.md`).

**Done when.** Unit tests on invented pages of the real structure cover complete, partial and
changed structures, HTML entities in titles, and text that looks like markup. End to end: an
in-page navigation never stores the previous page's facts under the new address, and a page read
in its tab is not fetched again.

### 3.5 — Subjects across sites

**Problem.** Without a common identity the three sites would be three separate graphs.

**Change.** BRIEF.md section 8, "Concept matching". `src/enrich/concepts.ts`: resolve Treccani
headwords and Il Post tags on it.wikipedia in batches of 50, all spellings of one text in the
same call, with results cached by text, including "no match".

**Blast radius.** `src/enrich/`, `facts`.

**Done when.** Unit tests: order of spellings, redirect, disambiguation refused, no match cached,
"DANTE ALIGHIERI" and "dante-alighieri" give the same subject. End to end: Wikipedia in two
languages and the Treccani entry of one invented subject share one `qid`.

### 3.6 — Topics

**Problem.** v1 uses the first category that survives a filter, which gives hundreds of
"clusters" such as "Nati a Firenze".

**Change.** BRIEF.md section 9. `src/core/topics.ts`: the closed list, the upstream mapping
(check the names on Wikimedia's documentation and cite the page in `docs/decisions.md`), the
tables for Il Post and Treccani, and the choice of one topic up to step 4. Step 5 is a pure
function used by the graph build. `src/enrich/topic-fallback.ts` for pages without raw topics.

**Blast radius.** New files, the queue's list of steps.

**Done when.** A unit test maps every upstream topic name; the examples of BRIEF.md section 9
(battle, composer, missing Italian topic with an English one) give the expected result; an
override wins over everything.

## 8. PHASE 4 — The graph as computation

### 4.1 — Subjects, edges and pruning

**Problem.** v1's edges are one parent per page plus a chain of pages in the order they were
saved. Reference: `buildEdges`.

**Change.** BRIEF.md section 10. `src/graph/build.ts`, pure: an archive and filters in, nodes and
typed edges out, each with its weight and the data of its reason. Inferred trails, pruning,
caps, counts of what was left out. All constants in `src/graph/params.ts`. Find links by a hash
lookup, not by comparing pairs.

**Blast radius.** New files.

**Done when.** Unit tests on small hand-made archives check every edge type, its weight and its
reason; a hub linked from everywhere does not end up with more than its share after pruning; the
same archive in another insertion order gives the same output. The `large` preset builds in under
3 s in Node.

### 4.2 — Clusters that keep their names

**Problem.** Community numbers change at every run; colours and places built on them would jump.

**Change.** BRIEF.md section 10, "Clusters". `src/graph/clusters.ts`: seeded Louvain, absorption of
small clusters, groups for unconnected subjects, names, majority topics, matching with the
previous build, the owner's names. Finish step 5 of the topic choice here.

**Blast radius.** New files.

**Done when.** Unit tests: the themed communities of the `medium` preset are recovered, with a
normalised mutual information of at least 0.8 over the pages that have facts; every node has a
cluster; adding 2 % new pages keeps the id of at least 90 % of the clusters; a renamed cluster
keeps its name after a rebuild.

### 4.3 — Layout

**Problem.** A full layout of 10,000 nodes takes about 21 s (BRIEF.md section 3), and one from
random positions is unreadable until near the end.

**Change.** BRIEF.md section 12. `src/graph/layout.ts`: place clusters by a small layout of the
cluster graph, sized so they do not overlap, then pages around their cluster, then ForceAtlas2
with Barnes-Hut in steps that can be interrupted, using the library's synchronous functions.
With saved positions: new nodes at the average of their neighbours, few iterations, and old
nodes held close to where they were.

**Blast radius.** New files.

**Done when.** Unit tests on `medium`: deterministic; after the first placement alone, nodes are
on average closer to their own cluster's centre than to any other; after adding 1 % new nodes,
the median movement of old nodes is under 2 % of the width; no position is ever NaN, including
for one node, no edges and identical points.

### 4.4 — The graph worker

**Problem.** Invariant 4: none of this may run on the page's thread.

**Change.** BRIEF.md section 12. `src/worker/graph.worker.ts`, its own bundle, with a typed
protocol: build with filters, progress, partial positions as transferable arrays, cancel, error.
It reads the database itself. Results are cached in `derived` under a fingerprint of the archive
and the parameters, so an unchanged archive opens from the cache. `src/ui/graph/client.ts` is the
page's side: the newest request wins, and a crash is reported with Retry.

**Blast radius.** New files, the build script.

**Done when.** End-to-end tests on `large`: the first positions arrive within 5 s; cancelling
stops the work within 500 ms; a second open uses the cache; a forced crash shows Retry, and it
works. No main-thread task over 200 ms while the worker runs with no renderer attached.

## 9. PHASE 5 — The graph on screen

### 5.1 — Explore: drawing

**Problem.** v1 redraws hulls, every label and label collisions on a 2D canvas on every frame.
Reference: `_drawHullLabels`.

**Change.** BRIEF.md sections 11 and 12. `src/ui/graph/renderer.ts` is the only file that knows
sigma: nodes coloured by topic, edges by type, labels by importance and zoom, cluster names when
zoomed out, live positions from the worker without rebuilding the graph, camera fit and buttons,
both themes. Read the installed sigma's own types and documentation before writing: version 4 is
recent, and its interface differs from version 3. Handle a lost context and missing WebGL.

**Blast radius.** `src/ui/graph/`, the Explore tab.

**Done when.** End-to-end tests on `medium`: the canvas is not blank (pixels are read back), zoom
and fit work, losing and restoring the WebGL context brings the picture back, and with WebGL
disabled the view offers the Library. Leaving the tab frees the renderer.

### 5.2 — Explore: asking why

**Problem.** A line nobody can explain is decoration (invariant 5).

**Change.** BRIEF.md section 11. Hover dims everything else, click opens the side panel: the pages
of the subject with links that open them, visits with dates, topic with override, connections
grouped by type and sorted by weight, each with its reason in a sentence, and clickable to move
to that subject. Dragging a node pins it, and pins are saved. Escape closes.

**Blast radius.** `src/ui/graph/`, `src/core/reasons.ts` (pure, the sentences).

**Done when.** Unit tests cover the sentence of each edge type in singular, plural and inferred
forms. End to end: the panel of an invented subject shows its three pages and one connection of
each type; overriding the topic changes the colour and survives a rebuild; a title containing
`<img onerror>` is shown as text.

### 5.3 — Explore: filters and search

**Problem.** Ten thousand subjects are only useful if a question can narrow them.

**Change.** BRIEF.md section 11. Filters for site, topic (the legend is the filter, with counts),
edge type and period, and a search that flies to the result. Site, topic and edge type act on
the drawn graph at once; the period rebuilds in the worker. The state lives in the address. State
the caps in words when they apply.

**Blast radius.** `src/ui/graph/`.

**Done when.** End-to-end tests: each filter alone and two together show exactly the expected
subjects; reload keeps them; on `large` a legend click is drawn within 300 ms; search finds
"entropia" typed without accents or capitals.

### 5.4 — Map

**Problem.** Ten thousand dots do not answer "what have I been reading about?".

**Change.** BRIEF.md section 11. `src/ui/map/`: one labelled bubble per cluster, sized by
subjects, coloured by topic, with the strongest connections between clusters and unconnected
groups set apart. SVG is enough: show at most 60 clusters, the rest counted as "and 25 smaller
groups", which opens them as a list. Opening a bubble goes to Explore limited to it. Rename in
place. This becomes the first tab once there is something to show.

**Blast radius.** `src/ui/map/`, the default tab.

**Done when.** End-to-end tests: bubbles do not overlap and labels do not collide on `medium` and
`large` (checked from the boxes); it works with the keyboard; a renamed cluster keeps its name
after new visits and a rebuild; the counts add up to all subjects.

### 5.5 — Focus

**Problem.** The surroundings of one subject are lost in the whole graph.

**Change.** BRIEF.md section 11. From any subject (panel, Library, popup): the subject in the
centre, neighbours one or two steps away, at most 150 by weight, with the same panel and reasons.
Back returns to the previous subject. Reuse the renderer of 5.1.

**Blast radius.** `src/ui/graph/`.

**Done when.** End-to-end tests: the neighbours shown are the expected ones at one and two steps;
the limit keeps the heaviest and says how many are hidden; Back works through three subjects.

### 5.6 — Speed and endurance

**Problem.** The budgets of BRIEF.md section 12 have so far been checked in parts. The complaint
this rebuild answers is a page that breaks with thousands of connections.

**Change.** An end-to-end suite, `tests/e2e/performance.spec.ts`, that asserts every graph budget
of section 12 on `large`, prints the numbers, and opens and closes the graph 20 times while
watching the heap. Then fix what fails, by measuring first. Try 20,000 subjects and 100,000
candidate edges as well: the caps must hold and the page must stay usable. Write the numbers and
the machine into `docs/performance.md`.

**Blast radius.** Anything under `src/graph/`, `src/worker/`, `src/ui/graph/`, without changing
what the graph shows. A budget is never loosened here; if one cannot be met, stop and report the
measurement.

**Done when.** The suite passes three times in a row, and `docs/performance.md` holds the numbers.

## 10. PHASE 6 — The rest of the app

### 6.1 — Library

**Problem.** v1 builds a table row per page and rebuilds it on every key press. Reference:
`renderList`.

**Change.** BRIEF.md section 11. A virtualised table with search (title, description, tags,
without accents), sorting, filters, "show other pages", topic override for one or many,
removal with Undo, "Show in graph", and adding a list of URLs with a report of what was not
recognised.

**Blast radius.** `src/ui/library/`.

**Done when.** End-to-end tests on `large`: fewer than 100 rows in the page at any time; search
within the budget; removal, Undo, and removal followed by a history import that does not bring
the page back; full use with the keyboard.

### 6.2 — Trails

**Problem.** How one page led to another is the original idea of WikiTrace, and v1 stores only
one parent per page.

**Change.** BRIEF.md section 11. `src/core/sessions.ts` (pure) and `src/ui/trails/`: sessions by a
30-minute gap, each a tree with times, inferred steps marked, newest first, loaded as you scroll.
Sessions of one page are folded together by day.

**Blast radius.** New files.

**Done when.** Unit tests: gap, branches, a page visited twice in a session, sessions over
midnight and over a change to daylight saving time. End to end: scrolling through the sessions of
`large` stays responsive and reaches the oldest.

### 6.3 — Popup, revisits and custom sites

**Problem.** The toolbar is where the extension meets daily browsing. Reference:
`setRevisitIcon`, `showBadge`, `popup/popup.js`.

**Change.** BRIEF.md section 11. The popup with this page's visits, dates and topic, add to the
reading list, "Show in graph", pause (everything, or this site). The revisit icon and a short
badge, drawn by the service worker. "Track this site" for any other site, and their management
in Settings; removing a site asks whether to keep its pages.

**Blast radius.** `src/ui/popup/`, the service worker, the site registry.

**Done when.** End-to-end tests with the popup opened as a page: states for a tracked article, a
revisit, an untracked site, a browser page; adding a custom site records the next visit;
pausing stops it; the popup is ready within 200 ms on `large`.

### 6.4 — Reading list

**Problem.** v1's reading list is a feature worth keeping, and its "mark as read" creates a
Wikipedia page record even for other sites. Reference: `MARK_AS_READ`.

**Change.** The Reading list tab: any page with a category, sort, search, filters by category and
site, remove with Undo. An item is marked as read by itself when the page is visited after it was
saved, and can be marked by hand.

**Blast radius.** `src/ui/reading/`, `src/db/`.

**Done when.** End-to-end tests for adding from the popup, duplicates, the automatic and manual
mark, filters, and items that came from v1.

### 6.5 — Settings, backup and deletion

**Problem.** The archive holds what Chrome has already forgotten, so it needs a backup that can be
trusted.

**Change.** BRIEF.md sections 13 and 14. `src/core/merge.ts` (pure, used again by 6.6), export and
import of the versioned JSON, the settings of section 11 with the plain-word explanation of what
each lookup sends, PNG export of the graph, and "Delete everything", which asks to type a word
and offers a backup first. Remind the owner to back up when the last one is over 30 days old.

**Blast radius.** `src/ui/settings/`, `src/core/merge.ts`.

**Done when.** Property tests: merge is idempotent, and gives the same result in either order, with
removals and overrides included. End to end: export, delete everything, import, and the archive
is equal to the first; the export contains no token or passphrase; a file from a newer version is
refused clearly; the PNG is not blank.

### 6.6 — Encrypted sync

**Problem.** v1 sends the archive in clear to a Gist that anyone with the link can read,
overwrites what other devices wrote, and cannot read back more than 1 MB. Reference:
`gistFetch`, `mergePayloads`, `SYNC_PULL`.

**Change.** BRIEF.md section 13. `src/background/sync.ts` and `src/core/crypto.ts`: gzip, AES-GCM,
files below 900 kB, pull, merge, push, a check that the remote did not change in between (then
merge again), the `truncated` case, and a manifest file written last so a half-finished push is
never read as whole. Manual button and an optional daily run. Clear messages for a wrong
passphrase, a revoked token, and no network.

**Blast radius.** The service worker, Settings; the manifest gains the GitHub hosts. The bench
gains a fake GitHub API.

**Done when.** End-to-end tests with two profiles: each gets the other's pages, a removal on one
arrives on the other, syncing again changes nothing, a change between pull and push is not lost.
Unit tests: no page title can be found in what is uploaded; a wrong passphrase changes nothing;
a missing part is an error, not an empty archive. No test calls GitHub.

## 11. PHASE 7 — Release

### 7.1 — One look, usable by everyone

**Problem.** Views built in separate tasks drift apart, and a graph shuts out whoever cannot use a
mouse.

**Change.** Go through every view in both themes at 1440, 1024 and 400 px with screenshots, and
look at them. Make spacing, type, buttons, empty states and words consistent. Keyboard order,
visible focus, names for icon buttons, `prefers-reduced-motion` (no animated layout). Colours of
the 11 topics distinguishable in both themes and never the only signal. Text that says what
happened and what to do.

**Blast radius.** `src/ui/` styles and markup. No behaviour.

**Done when.** An end-to-end test visits every view at the three widths in both themes and finds no
horizontal scroll, no unnamed button, and no focus that disappears. The report lists what was
changed after looking at the screenshots.

### 7.2 — Firefox

**Problem.** v1 runs on Firefox; so far only the Chrome build has been exercised.

**Change.** Check each API used against Firefox's documentation (background as an event page,
`storage.session`, host permissions that the user can refuse, `history`), handle refused host
permissions with a message and a button, set the minimum version accordingly, keep v1's add-on id
so Firefox updates in place, and add `web-ext lint` on `build/firefox` to `npm run lint`. Playwright
cannot load extensions in Firefox, so write `docs/firefox-check.md`, a ten-step manual check.

**Blast radius.** The manifest, the build script, the `lint` script.

**Done when.** `web-ext lint` reports 0 errors, each remaining warning is explained in
`docs/decisions.md`, and a unit test shows that the app works without the optional APIs.

### 7.3 — The whole journey, and the documents

**Problem.** Every part has its tests; nobody has yet walked from installation to a finished graph.

**Change.** One end-to-end test as a new owner: install, import the v1 file, import the history,
enrichment completes, Map, Explore, why two subjects are connected, remove a page, back up.
Rewrite `README.md` for version 2: what it does, installation with `npm run preview`, **moving from
v1 (export first, then install)**, history and Takeout, how to read the graph, sync, development.
Write `PRIVACY.md` from BRIEF.md section 14. Check each claim against the code. Check every
invariant of section 2 for its test, and add what is missing.

**Blast radius.** `tests/e2e/`, documents.

**Done when.** The journey passes; a table in the report names the test of each invariant; the
README's commands were run as written.

### 7.4 — Version 1 retires

**Problem.** Two extensions in one repository confuse everybody. The owner has exported v1's data
(the pause before this task).

**Change.** Remove v1's files (the list in section 1, rule 7) and the zips in `dist/`; they stay in
git history. Add `npm run package`, which writes versioned zips for both browsers to a git-ignored
folder, without `key` in the Chrome one. Mention in the README the last commit that holds v1. Run
the `audit` of `PROMPTS.md` on the documents and fix what it finds.

**Blast radius.** The repository root. Nothing in `src/` may depend on a removed file.

**Done when.** All gates pass; `npm run package` writes two zips, and the Chrome one, unzipped,
passes the smoke test; `git grep` finds no reference to a removed file outside `BRIEF.md`,
`PLAN.md` and `docs/decisions.md`.

## 12. Progress ledger

- [x] 0.1 Toolchain, gates and an empty extension
- [x] 0.2 Offline end-to-end bench
- [x] 0.3 Synthetic archives of any size
- [x] 1.1 Canonical keys and the site registry
- [x] 1.2 Database
- [x] 1.3 One way in: recordVisits
- [x] 2.1 Live tracking
- [x] 2.2 Dashboard shell
- [x] 2.3 Chrome history: the engine
- [x] 2.4 The Import page
- [x] 2.5 Google Takeout
- [x] 2.6 v1's data
- [x] 2.7 Automatic top-up
- [x] 3.1 The enrichment queue
- [x] 3.2 Wikipedia: identity and raw topics
- [x] 3.3 Wikipedia: links between visited pages
- [x] 3.4 Treccani and Il Post
- [x] 3.5 Subjects across sites
- [x] 3.6 Topics
- [x] 4.1 Subjects, edges and pruning
- [x] 4.2 Clusters that keep their names
- [x] 4.3 Layout
- [x] 4.4 The graph worker
- [x] 5.1 Explore: drawing
- [x] 5.2 Explore: asking why
- [x] 5.3 Explore: filters and search
- [x] 5.4 Map
- [x] 5.5 Focus
- [x] 5.6 Speed and endurance
- [x] 6.1 Library
- [x] 6.2 Trails
- [x] 6.3 Popup, revisits and custom sites
- [x] 6.4 Reading list
- [x] 6.5 Settings, backup and deletion
- [x] 6.6 Encrypted sync
- [x] 7.1 One look, usable by everyone
- [x] 7.2 Firefox
- [x] 7.3 The whole journey, and the documents
- [x] 7.4 Version 1 retires
