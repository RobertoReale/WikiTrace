# WikiTrace

Track, archive and visualise every Wikipedia page you visit — as a force-directed graph clustered by category.

**Version 1.4.0** — Chrome & Firefox (Manifest V3)

## Features

- **Automatic tracking** of every Wikipedia page you visit (or on scroll-to-bottom / manual save)
- **Permanent cumulative archive** stored locally in your browser (no account needed)
- **Wikipedia categories** fetched automatically and used to cluster pages in the graph
- **Graph view** — force-directed D3.js graph rendered on Canvas, with coloured clusters, navigation edges (A→B if you clicked through), chronological edges (for unlinked pages), pan/zoom, and PNG export
- **List view** — sortable by title / date / category, filterable by category and free-text search
- **Reading list** — save any page (Wikipedia or any website) for later, with a user-assigned category; filterable by category and domain
- **Custom site tracking** — add any website to WikiTrace and track its pages alongside Wikipedia
- **Revisit detection** — the toolbar icon changes and a badge appears when you revisit a previously saved page
- **Per-page visit counter** — tracks how many times you've visited each saved page
- **User categories** — override the auto-detected Wikipedia category on any page
- **Batch URL import** — paste multiple Wikipedia URLs to add them at once
- **Export / Import** — backup and restore your full archive as JSON
- **Cross-device sync** via GitHub Gist — push/pull your archive between Chrome, Firefox and Firefox for Android
- **Dark / light theme** — toggle from the popup

---

## Installation

### Chrome (unpacked extension)

1. Open Chrome and go to `chrome://extensions`
2. Enable **Developer mode** (top-right toggle)
3. Click **Load unpacked**
4. Select the `WikiTrace` folder (the one containing `manifest.json`)

### Firefox (temporary add-on)

1. Open Firefox and go to `about:debugging#/runtime/this-firefox`
2. Click **Load Temporary Add-On…**
3. Select `manifest.json` inside the `WikiTrace` folder

> Pre-built zip packages for both browsers are in the `dist/` folder.

The WikiTrace icon appears in the toolbar. Pin it for easy access.

---

## Folder structure

```
WikiTrace/
├── manifest.json
├── background.js          # Service worker — tracking, API queue, storage, sync
├── content.js             # Injected into all pages — scroll detection & referrer
├── popup/
│   ├── popup.html
│   └── popup.js           # Extension popup — current page status, stats, sync, settings
├── dashboard/
│   ├── dashboard.html
│   ├── dashboard.js       # List view, reading list, graph view (Canvas/D3), sites panel
│   └── dashboard.css
├── icons/
│   ├── icon16.png         # Normal state icons
│   ├── icon48.png
│   ├── icon128.png
│   ├── icon_revisit16.png # Revisit state icons
│   ├── icon_revisit48.png
│   └── icon_revisit128.png
├── lib/
│   └── d3.min.js
└── dist/
    ├── wikitrace-chrome.zip
    └── wikitrace-firefox.zip
```

---

## Save modes

Switch mode from the popup at any time:

| Mode | Behaviour |
|------|-----------|
| **Automatic** | Page saved as soon as it finishes loading |
| **On scroll** | Page saved when you reach the bottom |
| **Manual** | Page saved only when you click "Save to reading list" in the popup |

---

## Reading list

Any page — Wikipedia article, custom site, or generic URL — can be saved to the reading list with a user-chosen category. The reading list lives in the dashboard under its own tab and supports sorting by date, title, domain, and category, plus free-text search and domain/category filters.

---

## Custom site tracking

You can track pages from any website, not just Wikipedia. From the dashboard **Sites** panel, add a domain (e.g. `example.com`). WikiTrace will then record every page you visit on that domain and show them in a separate list and graph alongside your Wikipedia history.

---

## Cross-device sync (GitHub Gist)

WikiTrace can sync your full archive across all devices — including Firefox and Firefox for Android — using a private GitHub Gist as a free, zero-server backend.

### Setup

1. Go to **github.com/settings/tokens** → **Generate new token (classic)**
2. Tick only the **`gist`** scope → generate and copy the token
3. Open the WikiTrace popup → click **Sync** → paste the token → **Connect**
4. Click **Push →** to create the Gist on your first device

### Syncing a second device

1. Install WikiTrace on the new device
2. Open the popup → **Sync** → paste the same token → **Connect**  
   WikiTrace automatically finds your existing Gist
3. Click **← Pull** to import your archive

### Notes

- The Gist is created **private** automatically
- Merge strategy: union of all pages/entries, newer timestamp wins on conflict
- Wikipedia pages, reading list, tracked sites and custom-site data are all synced
- The token is stored locally only and never included in the synced Gist

---

## Developing version 2

Version 2 is being rebuilt in this repository under `src/`, following `PLAN.md`; the files at
the root described above are version 1 and stay untouched until v2 replaces them. It needs
Node.js 24 and npm.

```
npm ci                              # install the exact versions in package-lock.json
npx playwright install chromium     # once: the browser the end-to-end tests drive
```

| Command | What it does |
|---|---|
| `npm run build` | Bundles `src/` with esbuild into `build/chrome/` and `build/firefox/`, from the one source manifest `src/manifest.json` (its `$chrome` and `$firefox` blocks hold what differs) |
| `npm run typecheck` | Strict TypeScript over `src/`, `tests/` and `scripts/` |
| `npm run lint` | ESLint over `src/`, `tests/` and `scripts/`; any warning fails it. Then builds and runs `web-ext lint` on `build/firefox`, which fails on any error or on a warning not explained in `docs/decisions.md` |
| `npm test` | Unit tests (Vitest) in `tests/unit/` |
| `npm run e2e` | End-to-end tests (Playwright) that load `build/chrome` into Chromium on a temporary profile, on the offline bench: run the build first |
| `npm run perf` | The graph's timing suite (`tests/e2e/performance.spec.ts`, BRIEF.md section 12), which `npm run e2e` leaves out; its numbers go into `docs/performance.md` |
| `npm run preview` | Builds, then copies `build/chrome/` to `preview/chrome/` |

To try version 2 in Chrome, run `npm run preview` and load the folder `preview/chrome` with
**Load unpacked**. Load `preview/`, not `build/`: the tests rebuild `build/` all the time, and
nothing but `npm run preview` writes `preview/`. The Chrome manifest carries a fixed public
`key`, so the extension id is `apokomdbmjofpghmkgeenkgcmffnfbgl` whatever folder it is loaded
from. Clicking the toolbar button opens the popup, which opens the dashboard.

The end-to-end tests never touch the network. `tests/e2e/harness.ts` starts a local HTTPS server
with a certificate made at test time, and starts Chromium with every host name resolved to it
(`--host-resolver-rules`, `--ignore-certificate-errors`), so `https://it.wikipedia.org/wiki/…`
opens locally, in a tab and in the service worker's own `fetch`. The server plays it and en
Wikipedia (pages and `api.php`), Wikidata, Wikimedia's topic model, Treccani, Il Post and a
recipe blog no one tracks by default (`www.ricettario.example`, for custom sites) from the
invented fixtures in `tests/fixtures/sites/`. It logs every request, can be told to answer
429 with `Retry-After`, and fails the test on any host, path or parameter it has no fixture for.
A new end-to-end test imports `test` and `expect` from `./harness` instead of
`@playwright/test`.

Tests that need a whole archive generate one with `tests/fixtures/archive.ts`: from a seed and a
number of subjects it builds pages on the three sites, two years of visits in sessions, and
facts with links, topics, tags and shared Wikidata ids, always the same for the same seed. The
presets are `small` (200 subjects), `medium` (2,000), `large` (10,000, the archive of the speed
budgets) and `historyPreset()` (20,000 browser-history entries, 5,000 on our sites). The records
follow the types of `src/core/types.ts`.

A page is known by its canonical key (BRIEF.md section 6): `identifyPage` in `src/core/keys.ts`
turns any URL into `{key, site, kind, lang, title, url}`, or null when it is not a page of a
tracked site, and never throws. The sites themselves, the three defaults and the owner's own,
are in `src/core/sites.ts`.

The archive lives in the IndexedDB database `wikitrace` (BRIEF.md section 5). Its stores and
indexes are in `src/db/schema.ts`, built by numbered migrations: a schema change appends one to
`MIGRATIONS` and never edits a shipped one. `openArchive` in `src/db/index.ts` opens it; a
connection closes itself and calls `onClose('versionchange')` when a newer version asks for the
database, so the page can ask for a reload. `read` and `write` run one transaction each, and a
full quota fails a write with `QuotaError`. The unit tests run on `fake-indexeddb`.

Visits enter the archive one way only: live tracking and every importer turn what they saw into
`VisitInput` records (`url`, `time`, `title?`, `fromUrl?`, `how`, `source`) and call
`recordVisits` in `src/db/record.ts`, which writes a batch in one transaction and resolves with
counts of added, known, skipped (the page was removed) and invalid inputs. What a batch changes
is decided by the pure `planVisits` in `src/core/visits.ts`: reports of one page less than 2 s
apart are one visit, the one that knows its `from` wins, keys are resolved through `aliases`,
and the page's own title beats one read from its address; recording the same batch again, or
the same visits in any split and order, gives the same archive. `removePage` removes a page and
returns what `undoRemove` needs to put it back; `mergePages(alias, key)` makes a redirect an
alias of its target and moves its visits, topic override and reading-list entry there.

Live tracking (`src/background/tracking.ts`, BRIEF.md section 7.1) listens to `webNavigation`
and `tabs` from the top level of the service worker, with no content script, and records each
visit through `recordVisits`. The decisions themselves are pure, in `src/core/navigation.ts`: a
link or form is a visit from the page the tab showed, a link opened in a new tab is one from the
page of the tab that opened it, a reload or a step back records nothing, an in-page address
change to another page (`pushState`) is a visit and a section jump is not, and the title is
added to the visit when it arrives, without the site's name. The page each tab shows is kept in
`storage.session`, so a stopped service worker loses no origin. Nothing is recorded from an
incognito window, while tracking is paused, or on a paused site: the settings (`paused`,
`pausedSites`) are the `settings` record of the `meta` store (`src/db/settings.ts`). The
extension asks for `webNavigation`, `tabs`, `storage`, `unlimitedStorage`, `history` and
`alarms`.

Chrome's history (`src/import/history.ts`, BRIEF.md section 7.2) reaches back to before the
extension was installed. `scan(chrome.history, db)` reads all of it in one `search`, keeps the
addresses of tracked sites, reads their visits 50 addresses at a time, and returns a preview per
site (pages, visits, first and last visit, and how many visits the archive already has or would
skip because their page was removed, from `previewVisits`, which writes nothing). `run(db, scan,
{ sites, signal, onProgress })` records the chosen sites oldest first, 500 visits per
`recordVisits` call; cancelling stops after the batch being written, and running again
completes the archive. History records more than live tracking does: steps back, section jumps
and in-page address changes, all with the referrer of the document's load. The import skips
what live tracking skips, so importing over live visits adds none. It also works out each
visit's origin from the page the tab showed, and leaves out an origin it cannot be sure of.
Visits synced from other devices are imported too.

The top-up (`src/import/topup.ts`, run by `src/background/topup.ts`) runs the same import at
browser start and once a day, through the `chrome.alarms` alarm `top-up`, so what live tracking
missed (the extension off, broken or paused) and what Chrome sync brought from the phone reach the
archive before Chrome forgets it. Its cursor, in the `meta` record `topUp`, is the time up to which
history has been imported: the first complete import of Chrome's history on the Import tab sets it,
and the top-up does nothing before. Each top-up reads history from the cursor minus a day of
overlap (`collect(api, { since })`, which reads one more day only to find origins), imports every
tracked site not paused, and writes in slices of 500 visits, moving the cursor after each, so a
service worker stopped in the middle is followed by a top-up that goes on from there. It waits
while tracking is paused, and the `settings` field `topUp` turns it off.

Google Takeout (`src/import/takeout.ts`, BRIEF.md section 7.3) reaches further back than the 90
days Chrome keeps. The owner exports Chrome's History as JSON and chooses
`Takeout/Chrome/History.json` (or `BrowserHistory.json`) on the Import tab. The file is read in
a worker (`takeout-worker.js`, built from `src/import/takeout-worker.ts`) by a streaming JSON
reader written for this shape (`src/import/takeout-reader.ts`, no dependency), so a file of
hundreds of megabytes is never held in memory. The reader is tolerant: it reads any top-level
list of entries with `url` and `time_usec`, ignores fields it does not know, counts the entries
it could not read, keeps what it read before a file breaks off, and refuses a file that is not
Takeout's history with a message saying what to choose. Takeout has no referrer, so its visits
have no origin; reloads, subframes and section jumps within 30 minutes of their page's visit are
left out. The scan has the same shape as Chrome history's, so the same preview, `run` and report
follow. `node scripts/takeout-memory.mjs` measures the reader's heap on a generated 200 MB file;
it is run by hand, not by the gates.

Version 1's data (`src/import/v1.ts`, BRIEF.md section 7.4) comes in two ways. The file that v1's
Export button saves (and its older form, a bare list of pages) is chosen on the Import tab and
goes through the same preview, `run` and report. Where v2 is installed as an update of v1, the
service worker's `onInstalled` reads v1's `chrome.storage.local` once, deletes nothing there,
and records that it ran in the `meta` record `v1Migration`. Each v1 page is one visit at its
`timestamp`, coming from the page its `parentId` names; the key comes from its URL, since v1
merged pages of two languages with the same slug. v1's `visitCount` has no times, so it is kept
as the page's `v1Visits`, a minimum for the count shown (`displayedVisits`). A `userCategory`
becomes the owner's override: a topic when it names one, the text otherwise. The reading list
arrives keyed by page (by address for a page of no tracked site), and the custom sites go into
the `meta` record `customSites`. What the archive already holds wins, so importing twice is the
same as once, and nothing is written before the whole file is read.

The dashboard (`src/ui/`, BRIEF.md section 11) is Preact with signals. Each tab has an address
in the hash (`dashboard.html#/library`), so Back, Forward and reload keep the tab; the tabs are
listed in `src/ui/router.ts` and their views in `src/ui/views.tsx`. Each view renders inside its own
error boundary (`src/ui/boundary.tsx`), so a view that fails shows its message with Retry and
the other tabs go on working. `showToast` (`src/ui/toasts.tsx`) and `confirmAction`
(`src/ui/confirm.tsx`, a native `<dialog>`) are for any view, and `EmptyState`
(`src/ui/empty.tsx`) says what to do when there is nothing to show. Pages read the database
directly with `useArchive` (`src/ui/archive.ts`): every committed `write` is announced on the
`BroadcastChannel` `wikitrace-changes` with the stores it touched (`src/db/changes.ts`), and the
query runs again, so an open dashboard follows live tracking and imports by itself; the header's
counts of pages and visits per site work that way. Colours are design tokens, CSS variables for
the light and the dark theme in `src/ui/tokens.css`, whose text contrast a unit test checks;
the theme follows the system unless the owner picks one in the header.

Every view works from the keyboard and at any width (PLAN.md task 7.1). `tests/e2e/look.spec.ts`
opens each view and the popup, empty and with an archive, at 1440, 1024 and 400 px in both
themes, and fails on a page that scrolls sideways, a control without a name, or a Tab stop whose
focus cannot be seen: off screen, covered, or drawn no differently from the unfocused control.
Set `LOOK_SHOTS` to a folder to keep its screenshots. With `prefers-reduced-motion` nothing
moves: no transition, and the graph's camera jumps instead of gliding. The eleven topics'
colours are at least 0.1 apart in OKLab in each theme (a unit test checks it), and a colour is
never the only sign of a topic: the legend, the panel and the Library name it. Errors say what
failed, why, and what to do next (`showFailure` in `src/ui/toasts.tsx`).

Firefox (PLAN.md task 7.2) gets `build/firefox`: the background script runs as an event page,
the manifest asks for Firefox 153 or later (the first whose `webNavigation` events carry the
`documentId` live tracking relies on) and keeps version 1's add-on id,
`wikitrace@robertoreale.dev`, so that Firefox updates v1 in place. The APIs one browser lacks
are read through `maybe` (`src/background/optional.ts`): Firefox has no `tabs.onReplaced`, and
Firefox for Android has no `history`, so there the Import tab says to use a Takeout file or
sync instead, and the daily top-up does nothing. Firefox lets the owner refuse host permissions
and Chrome lets them withhold site access, so the dashboard checks the manifest's hosts and,
for those refused, says what waits (lookups, sync) and offers **Allow access**
(`src/ui/host-access.tsx`). `npm run lint` also runs `web-ext lint` on `build/firefox`
(`scripts/lint-firefox.mjs`). It fails on any error, and on any warning not explained in
`docs/decisions.md` and allowed in `scripts/firefox-lint-allowed.mjs`. Playwright cannot load
an extension into Firefox, so `docs/firefox-check.md` is the ten-step check to do by hand there.
To try it, build into a folder the tests do not rewrite (`node scripts/build.mjs --out <folder>`)
and load `<folder>/firefox/manifest.json` from `about:debugging#/runtime/this-firefox`.

The Import tab (`src/ui/import/`) puts Chrome's history, Takeout and v1 imports in the owner's
hands, with short instructions for making the Takeout export. A scan, or a Takeout file read, shows
a table per site: pages, visits, first and last visit, new visits and those already known.
Writing starts only when the owner presses Import for the sites ticked; sites with nothing new
start unticked. A progress bar and Cancel follow, and the report says what was added, what was
already there and what was skipped because its page was removed. The steps live in
`src/ui/import/flow.ts`, outside the view, so an import goes on while another tab is open. The
tab's "Automatic top-up" section has the top-up's switch and says when it last ran and what it
added. When
the extension is installed with an empty archive, the dashboard opens on this tab
(`dashboard.html#/import`).

Enrichment (BRIEF.md section 8) runs through the queue in `src/background/queue.ts`. Its jobs, one
per page and step, are in the `jobs` store; the steps are listed in `src/enrich/steps.ts`, and
tasks 3.3 to 3.6 add theirs. Each host is a lane: one request at a time, at least 1 s after
the end of the previous one for Wikimedia and 3 s for Treccani and Il Post, the newest visits
first. A 429 or 503 pauses the host for its `Retry-After`, or from 30 s doubling up to a day, and
costs the job no attempt; any other failure is tried again after 30 s, doubling, and fails for
good after 6 tries. Each host's last request and pause are in the `meta` record
`enrich-host:<host>`, so a new service worker keeps the spacing of the one before. The queue
works in slices of 20 s; the alarm `enrich` starts the next one, wakes a worker the browser
stopped in the middle, and every 30 minutes looks for pages imported while the worker slept. A
step's `version` raised makes it run again over the pages it finished. `src/enrich/http.ts` is the
only file that calls `fetch` for enrichment (a unit test fails if another one does): HTTPS to the
allow-list of hosts, which the manifest's `host_permissions` repeat, no cookies, no referrer, and
Wikimedia's `Api-User-Agent` naming this project. Under the header, the dashboard's status line
has the switch "Look pages up online" (setting `lookups`, which stops the queue at once, a request
in flight included), says how many pages are waiting, and lists the lookups that failed, with
Retry.

The first step, `wiki-meta` (`src/enrich/wikipedia.ts`), asks each language edition of Wikipedia
about 50 visited articles per call (`prop=cirrusdoc|pageprops|description|redirects`), following
`normalized`, `redirects` and `continue`. It saves in `facts` the Wikidata id, the description, the
article topics of `weighted_tags` (scores out of 1000 become 0 to 1; a page without `cirrusdoc`
simply has none yet) and `titleHashes`: 53-bit hashes (`src/core/hash.ts`) of the page's title and
of the redirects into it, with its language. A title that redirects, or that MediaWiki writes
otherwise, becomes an alias of the page's own key through `mergePages`, so its visits join the
target's. A namespace other than 0 makes the page `other`; a title that does not exist gets facts
with status `missing` and is not asked about again.

The second, `wiki-links`, asks for the links of one visited article at a time (`prop=links` in
namespace 0, 500 per call, continued) and saves them in `facts` as `linkHashes`, hashed the same
way. A long article takes several calls; after each, the links read so far and the answer's
`continue` are saved in `linksCursor`, so a worker the browser stops goes on from there, and
`linkHashes` keeps the last complete list until the fetch ends. A link matches a page when its
hash is among the page's `titleHashes` (`linksTo` in `src/core/hash.ts`): a link written through
a redirect matches the redirect's target, and the same title in another language matches nothing.

The steps `treccani` and `ilpost` (`src/enrich/treccani.ts`, `src/enrich/ilpost.ts`) read one
visited Treccani entry or Il Post article at a time from the `__NEXT_DATA__` its page embeds,
extracted from the HTML as text by `src/enrich/nextdata.ts` (the service worker has no DOM
parser), skipping comments and the text of other scripts. Every field may be missing. A Treccani
entry gives its headword, its work, its categories (`cat1` and `cat2`), its tags and the entries
its text links to, stored like Wikipedia's links: 53-bit hashes of the linked entry's key, matched
against the key's hash in that entry's `titleHashes`. An Il Post article gives its headline (from
the page's head), its main category and its tags. The site's title also becomes the page's title
by the rule of `recordVisits`. A page that answers 404 gets facts with status `missing`; a page
without the data in the structure these readers know fails, with a Retry. When a tab shows the
page, the content script `tab-reader.js` (on `www.treccani.it` and `www.ilpost.it` only) hands its
`__NEXT_DATA__` to the service worker instead of a fetch, which is used only if the route the data
was made for (`page` with `query` put in) is the tab's own address: a page that moved on with
`pushState` keeps the first page's data, and the new page is fetched.

Every page gets one topic of a closed list of eleven, or `unsorted` (`src/core/topics.ts`). The
owner's override wins; then the page's own Wikimedia topics, the best score of at least 0.5, where
places and biographies count only when nothing else does (a battle is history, not Europe); then
the topic of the Wikipedia article with the same Wikidata id; then Il Post's main category or
Treccani's categories through tables; then, in the graph, the majority of at least three
neighbours. All 64 names of Wikimedia's taxonomy are mapped; an unknown one is logged and ignored.
The step `topic-fallback` (`src/enrich/topic-fallback.ts`) finds topics for Wikipedia articles
that have none: the English article of the same item (its title from Wikidata's sitelinks, its
topics from en.wikipedia), or else Wikimedia's per-page topic model. Its job moves to the lane of
the host each stage asks, and what it learns about an item is cached in `meta` as
`topic-fallback:<qid>`.

The graph is built by `buildGraph` in `src/graph/build.ts`, a pure function for the graph worker:
the archive and filters (period, sites, edge types) in, subjects and typed edges out, with counts
of what was left out. A node is a subject: the pages that share a Wikidata id, on any site and in
any language, or one page that has none; only articles are drawn. Every edge has a weight and the
data its reason is told from: `trail` (you went from A to B, recorded or, for a link with no
recorded origin, inferred from the most recent page within 30 minutes that links to B), `link`
(A's article links to B, divided by the degree of both ends), `about` (an Il Post article is
tagged with subject B) and `shared` (uncommon tags in common). Links are found by looking each
link hash up in a map of title hashes. `link` and `shared` edges are pruned to the six heaviest
of either end; at most 10,000 subjects and 60,000 edges are shown. Every constant is in
`src/graph/params.ts`, and the same archive in any order gives the same graph.

Clusters come from `clusterGraph` in `src/graph/clusters.ts`, also pure: Louvain
(`graphology-communities-louvain`) on the pruned graph, with a fixed seed. A cluster of fewer than
five subjects joins the neighbour cluster it is most connected to; subjects with no edge are
grouped by topic ("Unconnected · Science & mathematics"). A cluster is named by its three subjects
with the highest weighted degree inside it and coloured by its members' majority topic. Given the
last build's clusters, a new one keeps the id and colour of the old one it shares at least 30 % of
its members with (Jaccard), so places, colours and names do not jump. An id is `cluster:` and the
subject the cluster was first named after; the owner's name for a cluster is an override under
that id, and a cluster with no last build to match still finds it through that subject. The
same function finishes the topic choice: a page with no topic of its own takes the one more than
half of at least three neighbours have.

Positions come from `startLayout` in `src/graph/layout.ts`, pure and deterministic like the rest.
The first placement already shows the map. Clusters are laid out as a small graph of discs, each
sized by its members and scaled so that none overlaps, and each cluster's subjects fill its disc,
the most connected at the centre. ForceAtlas2 (`graphology-layout-forceatlas2`, LinLog,
Barnes-Hut) then refines it in steps of four iterations, and the caller can stop or report between
any two. Given positions saved from an earlier layout, the map does not reshuffle. Old subjects
start where they were and new ones at the average of their neighbours. A short refinement follows,
after each step of which every old subject is pulled halfway back to its place. No position is
ever NaN: points that coincide are moved apart, and a saved position that is not finite counts as
none. The layout's constants are `LAYOUT_PARAMS` in `src/graph/params.ts`.

All of this runs in the graph worker, never on a page's thread: `graph-worker.js`, a bundle of its
own built from `src/worker/graph.worker.ts`, with its protocol typed in `src/worker/protocol.ts`.
A page asks for a build with filters. The worker reads the archive itself and reports its stages.
It sends the graph, then the positions as a transferred `Float32Array`: the first placement at
once, the layout's progress about four times a second, then the final ones. Subjects travel as
objects; edges travel as typed arrays of indexes, types and weights, and their reasons stay in the
worker. The finished build is cached in `derived` as `graph`, under a fingerprint
(`src/worker/fingerprint.ts`) of what the build reads, its filters and every parameter. An
unchanged archive opens from there; a changed one is built again, starting from the cached
clusters and positions. `CACHE_FORMAT` in `src/worker/cache.ts` is raised whenever the build, the
clustering or the layout changes its output. The page's side is `GraphClient` in
`src/ui/graph/client.ts`. The newest request wins, and whatever comes for an older one is dropped.
A cancelled build that has not stopped within 250 ms is stopped by terminating the worker, since
a layout step cannot be interrupted. A crash of the worker, or a build that fails, is reported
with Retry.

The Explore tab (`src/ui/graph/explore.tsx`) draws the graph with sigma 4 and WebGL 2. Only
`src/ui/graph/renderer.ts` imports sigma. The dashboard is built as an ES module with code
splitting, and Explore loads the renderer with `import()`, so other views never load sigma's
900 KB. The renderer takes the worker's graph and then each new set of
positions, which move the drawn nodes without rebuilding anything, so a first layout is seen
refining. Subjects are coloured by topic and edges by type (`src/ui/graph/palette.ts`, a palette
per theme). Subjects are sized by visits, and labelled by importance: the biggest first, more as
you zoom in. Zoomed out, the biggest clusters' names are written over the graph
(`src/ui/graph/drawing.ts` places them). The +, − and Fit buttons and the wheel move the camera,
and the zoom is shown between them. A lost WebGL context is restored with its picture, and
meanwhile the view says so. Without WebGL the view says so and offers the Library. Leaving the
tab terminates the worker and frees the renderer and its WebGL context.

Every line on the graph can say why it is there. Hovering a subject fades everything outside its
neighbourhood. Clicking it opens its panel (`src/ui/graph/panel.tsx`): its pages with links that
open them, its visits with dates, its topic, and its connections, grouped by type and sorted by
weight. Each connection has its reason in a sentence, such as "You opened it from *Entropia*
twice", "*Dante Alighieri* links to it" or "Shares the tag *ucraina* with *Il grano*". The
sentences come from `src/core/reasons.ts`, which is pure; inferred trails say "probably". The
reasons stay in the worker, and the panel asks for those of its subject with a `connections`
message. A connection moves to the subject at its other end. The chosen subject is in the address
(`#/explore?subject=Q11`). Escape closes the panel. Choosing a topic for the subject writes it
as an override on each of its pages, colours the subject at once and rebuilds the graph without
moving the camera. Dragging a subject pins it where it is dropped. Pins are kept in `meta` as
`graphPins`, outside the derived cache, and the worker's positions no longer move a pinned
subject. Unpin in its panel lets it go.

Above the graph, filters narrow it (`src/ui/graph/filters.ts`, `src/ui/graph/filter-bar.tsx`):
sites, edge types, a period, and the legend of the topics, which is the topic filter. Each choice
shows how many subjects or connections it holds. Site, topic and edge type hide subjects and
edges of the graph already drawn, in the next frame, through sigma's `isHidden` state; a subject
shows when one of its sites and its topic are let in, an edge when both its subjects show and its
type is let in. The period asks the worker for another graph, with the visits of those days
only. The status says how much is shown ("Showing 120 of 2,000 subjects · 300 of 8,123
connections"), and a line below it says in words when a cap of the build applies. The filters are
in the address with the subject (`#/explore?site=wikipedia&topic=science,history&edge=trail,link&from=2026-01-01&to=2026-03-31`),
so a reload or a link keeps them. A search box finds subjects by name and by their Wikipedia
pages' titles, whatever the accents and capitals (`src/ui/graph/search.ts`), and flies to the one
chosen.

The Map tab (`src/ui/map/view.tsx`) is the one the dashboard opens on. It draws one bubble per
cluster in SVG, its area in proportion to its subjects, in its topic's colour, named, with
lines for each bubble's three strongest connections to other clusters. The groups of
unconnected subjects are set apart below, under "Not connected to the rest". At most 60 bubbles
are drawn, the largest; the others are counted ("and 64 smaller groups"), which opens them as a
list. The bubbles are placed in the graph worker, when a build asks for them with `map: true`
(`src/graph/map.ts`, constants in `MAP_PARAMS`), and sent in a view without the subjects and
edges, which the Map does not draw (`packMap`),
each as near as it can be to the clusters it is most connected to, and each with its label as one
rectangle that no other one overlaps; a label longer than its room is cut short with an ellipsis
once measured. Opening a bubble goes to Explore limited to that cluster
(`#/explore?cluster=cluster%3AQ11`), with "Every cluster" to lift the limit. Tab moves from
bubble to bubble, Enter opens one, and F2 or Rename names it in place; the name is an override
keyed by the cluster's id (`src/ui/map/names.ts`), which a cluster keeps from build to build, so
the name lasts. An empty name gives the automatic one back.

The Focus tab (`src/ui/graph/focus.tsx`) shows one subject and its surroundings: the subject in
the centre, the subjects one step away on a ring around it, and those two steps away on a ring
outside, each beside the neighbour it is reached through. "One step" and "Two steps" choose how
far it reaches. It shows at most 150 subjects with the one in the centre, and keeps the
heaviest: a neighbour one step away weighs the weights of its edges to the subject added up, one
two steps away the weaker edge of its strongest path. A line under the bar says how many are
hidden ("11 more neighbours, with weaker connections, are hidden…"). Choosing the subjects and
placing them is the graph worker's (`src/graph/focus.ts`, constants in `FOCUS_PARAMS`): the view
asks for Focus's build, which sends no subjects (`focus: true`), then for one subject's
surroundings at a time with a `focus` message, answered at once. The picture is drawn by Explore's
renderer, every subject labelled as space allows and the one in the centre marked. Its panel is
Explore's, with the subject's pages, visits, topic and connections with their reasons. Clicking a
subject, a connection in the panel or a name in the list of the subjects shown moves to it, in a
new entry of the history: Back, the browser's or the view's own, which names the subject it
returns to, goes back through the subjects seen. The subject and the steps are in the address
(`#/focus?subject=Q11&steps=1`): a subject's panel in Explore opens Focus on it with "Focus on its
surroundings", and the popup's "Show in graph" links to it the same way.

The Library (`src/ui/library/`, BRIEF.md section 11) lists every page of the archive in a
virtualised table: only the rows in view and a few around them are in the page, never more than
90 (`window.ts`), at a fixed row height, with spacer rows for the rest. Each page's row is made
once per read of the archive (`rows.ts`), with its title, description and tags folded without
accents or capitals, so a key press in the search only filters rows already sorted; on `large`
a key press shows its results in some 20 ms against the 150 ms budget. A row's title is the
graph's name for the page, and its topic the choice of steps 1 to 4 of BRIEF.md section 9, so an
override shows at once; failing those, the topic the last graph built found from the page's
neighbours (the cached `pageTopics`), else unsorted. Filters: site, topic, a period (pages with a
visit between two days, through the visits' index on time) and "Show other pages", for the pages
that are not articles. The owner selects rows and gives them a topic or takes it away
(`setSubjectTopic`), removes them with Undo (`removePage` and `undoRemove`, so an import skips
the visits they had), opens a page's subject in Explore with "Show in graph", and adds pages by
pasting addresses (`add.ts`): each page the archive lacks gets one visit now with the source
`manual`, through `recordVisits`; a page already there is left as it is, and the lines that name
no tracked page are listed and left in the box. Everything works from the keyboard: `/` goes to
the search; in the table the arrows, Page Up, Page Down, Home and End move between rows, Space
selects, Ctrl+A selects every row shown, Delete removes, Escape clears the selection, Tab reaches
the controls of the row in focus, and Ctrl+Z undoes the last removal while its message is shown.

Trails (`src/ui/trails/`, BRIEF.md section 11) shows the reading sessions, newest first. The
split and the trees are pure (`src/core/sessions.ts`): visits more than 30 minutes apart are in
different sessions, measured in real time, so midnight and a change to daylight saving time cut
nothing. Every visit is a node, so a page read twice in a session appears twice: a visit hangs
below the most recent earlier visit to the page it came from, and one whose origin was not
recorded but which followed a link hangs below the most recent page of the 30 minutes before that
links to it, as the graph infers its trails, marked "probably". Pages and origins are resolved
through the aliases first, as the graph does, so a visit that came from a redirect merged since
hangs below the visit to its target. A recorded origin not visited earlier in the session is
named beside the visit. Sessions of a single page are folded together
by the local day they started on. The sessions are read as the owner scrolls (`load.ts`): back
from the newest visit through the visits' index on time, a stretch of time at a time, with the
pages and facts of each batch; a session is shown once nothing older can join it. Only the
sessions near the view are in the page (`window.ts`), each measured once shown; on `large`, 7,042
sessions are scrolled through in 9 to 25 s with at most 25 in the page.

The popup (`src/ui/popup/`, BRIEF.md section 11) describes the page in the current tab: a
browser page, a site no one tracks (with "Track this site"), or a page of a tracked site, with
whether it is recorded or paused, its visits, first and last dates, the newest visits and its
topic. From there the page goes to the reading list, opens in Focus ("Show in graph"), and
recording is paused, everything or the page's site. It reads only by key, the page through its
aliases and its newest visits through the visits' index, so on `large` it is ready in about 60 ms
against a budget of 200. The service worker draws the toolbar button of each tab after each
navigation (`src/core/toolbar.ts`, `src/background/toolbar.ts`): a tick for 2 s on a first visit,
and on a revisit version 1's revisit icon with the number of visits on the badge. The sites the
owner adds are kept in the archive (`src/db/sites.ts`) and read by live tracking at every
navigation, so a site added in the popup or in Settings is recorded from the next visit. The
Settings tab holds the pause, a switch per site and the added sites; removing one asks whether
its pages go too, with Undo either way.

The Reading list (`src/ui/reading/`, `src/db/reading.ts`) holds the pages saved from the popup,
of any site, and those version 1's export or storage brings. A page of a tracked site is kept
under its page key; any other address under the address itself, without its fragment, and saving
a page already there, under either key, adds nothing. The tab searches titles, categories and
sites without accents, filters by category, site and whether read, and sorts by date saved,
title, site or category; the category is changed in place, and an entry is removed with Undo.
An entry is read once its page has a visit after it was saved: the list works this out from the
visits when it reads them, through the visits' index on `[page, time]`, so recording a visit
writes nothing to the list, and an entry saved before its site was tracked finds its page by its
address. Marked read by hand, it stays read; marked unread, only a later visit marks it read
again. Version 1 marked an entry read by deleting it and writing a Wikipedia page record for any
site; nothing of the kind is written here.

Settings (`src/ui/settings/`) also holds the switch for online lookups, with what each one sends,
in plain words; the backup; and "Delete everything". "Download a backup" saves one JSON file
(`src/core/backup.ts`): the pages, visits, aliases, topic overrides and cluster names, removals,
reading list and custom sites, the settings without any secret (named one by one, so a token or
passphrase added later is never exported) and a format version. Enrichment is not in it: the queue
looks the pages up again. "Import a backup" merges the file into the archive in one transaction
with `mergeArchive` in `src/db/record.ts`, through the pure `mergeRecords` of `src/core/merge.ts`,
which sync will use too: visits are united under the 2-second rule, a removal keeps its latest
time and drops the visits it covers, and an override or a reading-list entry is settled by time,
the newest winning (an override records when the owner set it, and one taken away is kept, dated,
so that an older copy does not bring it back). Merging twice changes nothing, and the order of
the two copies does not matter. A file from a newer version is refused before anything is
written. The file's settings are taken only by an archive that has none of its own, as after
"Delete everything", which empties every store once the owner has typed a word, and offers a
backup first. Over every view, a reminder offers a backup when the last one, or without one the
oldest visit, is more than 30 days old; "Later" puts it off for a week. Explore's "Save as PNG"
saves the graph as it is drawn.

Sync (Settings, run by the service worker in `src/background/sync.ts`) keeps the archives of
several browsers together through a secret GitHub Gist, always encrypted. The archive, written as
a backup file without the settings, is gzipped and sealed with AES-GCM under a key derived from
the owner's passphrase (PBKDF2-SHA-256, `src/core/crypto.ts`), and its base64 is cut into files
below 900 kB; a manifest in clear names them with their size and hash (`src/core/sync.ts`). A
sync pulls, merges with `mergeArchive` as an import does, and pushes unless the Gist already
holds the archive: it writes the parts under new names, reads the Gist again, merges again if
another browser pushed meanwhile, and writes the manifest last, deleting the parts it replaces,
so that a push stopped half-way is never read as whole. A part GitHub's API cuts short
(`truncated`) is downloaded from its raw address. A wrong passphrase, a missing part, a revoked
token or no network stops the sync with a message that says so. The token and the passphrase
stay in a `meta` record of their own: never exported, synced or logged. Settings has "Sync now",
"Sync once a day", and "Start a new Gist" for a forgotten passphrase, which leaves the old Gist
as it is; version 1's Gist is never touched. The bench plays GitHub
(`tests/fixtures/sites/github.ts`), and no test calls it.

Technical decisions are logged in `docs/decisions.md`.

---

## Roadmap

- [ ] Firefox add-on store release
- [ ] Auto-sync on browser close / on a schedule
- [ ] Selective sync (choose which categories or sites to include)
- [ ] Self-hosting option (sync to your own server instead of GitHub Gist)
