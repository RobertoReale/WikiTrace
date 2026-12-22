# BRIEF — WikiTrace 2

The specification of the rebuild. `PLAN.md` says in which order it is built; each task there
names the section to read here. "v1" is the extension at the root of this repository
(`manifest.json`, `background.js`, `dashboard/`, `popup/`), version 1.4.0.

## 1. Goal

A browser extension that remembers **every page the owner visits on Wikipedia, Treccani and
Il Post**, fills in the past from Chrome's history, and shows it as a graph that means
something: pages sit near each other because they are about related things, and every line can
say why it is there. It stays fast with thousands of pages and tens of thousands of
connections.

**Finished means**, on the owner's machine:

1. Importing Chrome's history brings in every visit to the three sites that Chrome still
   holds, with dates and the page each one was opened from; importing twice adds nothing.
2. New visits are recorded on their own, including links opened in a new tab.
3. The graph opens with 10,000 pages and 60,000 connections without freezing the tab (budgets
   in section 12).
4. Every cluster has a name, every page has a topic or is counted as unsorted, and clicking a
   connection says in words why it exists.
5. Nothing from v1 is lost: its JSON export imports into v2.

## 2. What happens to v1's features

| v1 | v2 |
|---|---|
| Automatic tracking of Wikipedia | Kept, extended to Treccani and Il Post by default |
| Save on scroll / manual save | **Dropped.** With history import every visited page arrives anyway, so the modes would only create gaps. Tracking can be paused, globally or per site |
| Graph: categories as clusters, 100 newest pages, navigation and chronological edges | Replaced (sections 9–12). Chronological edges are dropped: they join pages only because one was saved after the other |
| List, search, sort, filters | Kept, virtualised |
| Reading list | Kept |
| Custom sites | Kept |
| Revisit icon, badge, visit count | Kept; visits now keep their times |
| User category on a page | Kept, as a topic override that always wins |
| Batch URL import | Kept |
| JSON export / import | Kept; v1 files import too |
| GitHub Gist sync | Kept, encrypted and merging (section 13) |
| Dark / light theme, PNG export | Kept |
| Chrome and Firefox | Kept; Chrome is the primary target |

The interface stays in English, as in v1.

### Defects of v1 the rebuild must not repeat

- `extractSlug` matching ignores the language: a page is "already saved" when any other page
  has the same slug (`background.js`, `savePage`), so `it.wikipedia.org/wiki/Roma` and
  `en.wikipedia.org/wiki/Roma` become one record.
- All pages live in one `chrome.storage.local` value that is read, scanned and rewritten on
  every visit.
- The category queue (`apiQueue`) and the tab state (`tabStateMap`) live in the memory of a
  service worker that the browser stops when idle; queued lookups are then lost for good.
- A page has one `parentId`, set once. A second path to the same page leaves no trace, so the
  "graph" is a set of trees.
- Only a visit *count* is stored, never the times.
- `IMPORT_PAGES` writes without the mutex and loses a concurrent save.
- The graph runs its simulation and draws hulls and label collisions on the main thread, on
  every frame. The default limit of 100 nodes hides it.
- The list builds one table row per page.
- `normalizeUrl` drops the query string on custom sites, merging pages that differ by `?id=`.
- `SYNC_PULL` parses the Gist's `content` without checking `truncated`. GitHub cuts content at
  1 MB, so sync breaks as the archive grows. `SYNC_PUSH` overwrites the remote without merging,
  and records are keyed by random ids, so one page saved on two devices becomes two.
- The README calls the Gist private. A secret Gist is readable by anyone who has its URL.

## 3. Facts measured on 2026-12-18

Measured with throwaway probes on the owner's machine (Windows 11, Intel Iris Xe, Node 24,
Chromium 159 in an empty profile). No personal history was read. Trust these over memory; if
one turns out false, record it in `docs/decisions.md`.

**`chrome.history`**

- `search({text: '', startTime: 0, maxResults: 0})` returns everything: 20,004 entries in
  0.6 s. Without `startTime` it covers only the last 24 hours, without `maxResults` only 100.
- `getVisits` for 5,003 URLs, 50 at a time: 0.24 s.
- `VisitItem` has `visitId`, `referringVisitId`, `transition`, `visitTime`, `isLocal`.
  For a link followed **in the same tab**, `referringVisitId` is the visit it came from.
  For a link opened **in a new tab it is `"0"`**, with `transition: "link"`: the origin is lost.
- A `#section` jump and a `history.pushState` each create a separate URL entry with its own
  visit.
- Measured again in task 2.3 (docs/decisions.md): `referringVisitId` is precisely the visit that
  loaded the document the link was followed in. So a section jump or a `pushState` refers to what
  the document's load referred to ("0" after a typed load), and so does a link followed after the
  back-forward cache restored the page. A step back or forward adds a visit with the transition
  and referrer of the entry it returns to. `VisitItem` has no transition qualifiers.
- Chrome keeps about 90 days locally (third-party sources agree; not in the official API page).
  Older visits are available only from Google Takeout, if sync was on.

**`chrome.webNavigation`**

- `onCreatedNavigationTarget` gives `sourceTabId` for a link opened in a new tab, before that
  tab's `onCommitted`: live tracking can keep the origin that history loses.
- `onCommitted.timeStamp` and history's visit time for the same navigation differ by 1–3 ms.

**Wikipedia's API** (`https://<lang>.wikipedia.org/w/api.php`, `action=query`)

- One call with 50 titles and `prop=cirrusdoc|pageprops|description|redirects` returned all 50
  complete in 2 s. `cirrusdoc` with `cdincludes=weighted_tags` holds the **article topics**
  (`classification.prediction.articletopic/STEM.Physics|890`) from Wikimedia's
  language-independent model: 49 of 50 random Italian articles had one. `pageprops` holds
  `wikibase_item` (the Wikidata id, the same for `it:Roma` and `en:Rome`).
- Some important pages have no topic: `it:Dante Alighieri` has none, `en:Dante Alighieri` has
  `Culture.Philosophy_and_religion`. Hence the fallbacks in section 9.
- `redirects=1` resolves `Battiato` to `Franco Battiato`.
- `prop=links` returns at most 500 links per call over all titles; `it:Entropia` alone has 282.
  Link titles are as written in the article, so they can be redirects.
- **A short burst of unthrottled calls was answered with HTTP 429.** Throttling is a
  requirement, not a courtesy.
- The response says `cirrusdoc` is meant for internal use and may change. The per-page
  fallback is
  `POST https://api.wikimedia.org/service/lw/inference/v1/models/outlink-topic-model:predict`
  with `{"page_title": "Entropia", "lang": "it"}`, which answered with the same topics.

**Treccani** (Next.js)

- Every entry page embeds `<script id="__NEXT_DATA__">` with `props.pageProps.data`: `title`,
  `opera`, `type`, `categories[]` (`cat1_label`, `cat2_label`, `cat3_label`), `tags[]`
  (`label`), `content` (HTML with links to other entries).
- Its own category can be wrong: "DANTE ALIGHIERI" in the Enciclopedia Italiana is filed under
  "diritto civile". A match with Wikipedia therefore wins over Treccani's category.
- `/enciclopedia/entropia` redirects to `/enciclopedia/entropia/`. `/enciclopedia/Entropia/`
  answers 200 without a redirect: letter case must be folded.
- The same headword exists in several works: `entropia/`,
  `entropia_(Enciclopedia-della-Scienza-e-della-Tecnica)/`.
- `/enciclopedia/scienze_naturali_e_matematiche/fisica/` is a category listing, not an entry.

**Il Post** (Next.js)

- Articles are `/<yyyy>/<mm>/<dd>/<slug>/`. `__NEXT_DATA__` holds
  `props.pageProps.data.data.main.data.main_category` ("Economia") and
  `props.pageProps.data.data.taxonomy_info.data[]` with `name` and `taxonomy` (`post_tag` or
  `category`): stellantis, automotive, crisi industria.

**Graph libraries** (synthetic graphs)

| Nodes / edges | Louvain | ForceAtlas2, per iteration | sigma 4.1.2: start, median frame while panning, p95 |
|---|---|---|---|
| 2,000 / 8,000 | 22 ms | 12 ms | 892 ms (first run), 7 ms, 17 ms |
| 5,000 / 25,000 | 36 ms | 30 ms | 220 ms, 7 ms, 12 ms |
| 10,000 / 60,000 | 90 ms | 69 ms | 294 ms, 14.5 ms, 21 ms |
| 20,000 / 100,000 | 115 ms | 156 ms | not measured |

A full layout of 10,000 nodes (300 iterations) is therefore about 21 s: fine in a worker,
impossible on the page's thread. A full `refresh()` at 10,000 nodes took 260 ms.

**Tests**

- Playwright loads an unpacked extension in its bundled Chromium, headless.
- `--host-resolver-rules="MAP * 127.0.0.1:<port>"` with `--ignore-certificate-errors` and a
  local HTTPS server makes `https://it.wikipedia.org/wiki/A` a local page, **for tabs and for
  the service worker's own `fetch`**. The whole product can be tested offline on real URLs.

## 4. Architecture

TypeScript, bundled by esbuild into `build/chrome/` and `build/firefox/` (git-ignored).

```
src/
  core/       pure logic, no browser API: canonical keys, sites, visits, merge, topics
  db/         IndexedDB schema and queries (idb)
  background/ service worker: live tracking, enrichment queue, alarms, messages
  import/     history, Takeout, v1 JSON, URL list: each yields visits to one entry point
  enrich/     wikipedia, treccani, ilpost, concepts, topics
  graph/      edges, weights, clusters, layout; runs inside the graph worker
  worker/     the graph worker's entry point and message protocol
  ui/         dashboard (Preact) and popup
tests/
  unit/  e2e/  fixtures/
```

Rules that keep it simple:

- **One way in.** Live tracking and every importer produce the same `VisitInput` records and
  call the same `recordVisits`. Deduplication lives there and nowhere else.
- **Raw data and derived data are separate.** Pages, visits, overrides and the reading list are
  the archive. Enrichment, edges, clusters and positions can be thrown away and rebuilt.
- `core/` and `graph/` import no browser API, so they are tested in plain Node.
- The service worker can die at any moment. Nothing that matters lives only in its memory.

Runtime dependencies: `preact`, `@preact/signals`, `idb`, `graphology`,
`graphology-communities-louvain`, `graphology-layout-forceatlas2`, `sigma`. Development:
`typescript`, `esbuild`, `eslint`, `typescript-eslint`, `vitest`, `fake-indexeddb`,
`@playwright/test`, `@types/chrome`, `@types/node`, `web-ext`. Versions are pinned by
`package-lock.json`.

## 5. Data model (IndexedDB `wikitrace`)

| Store | Key | Holds |
|---|---|---|
| `pages` | `key` (section 6) | `site`, `kind` (`article` / `other`), `url`, `title`, `lang?`, `firstVisit`, `lastVisit`, `visitCount` |
| `visits` | auto | `page`, `time` (ms), `until?` (ms), `from?` (page key), `how` (`link`, `newtab`, `typed`, `other`), `source` (`live`, `history`, `takeout`, `v1`, `manual`). Unique index on `[page, time]` |
| `aliases` | alias key | the canonical key it resolves to |
| `facts` | `key` | enrichment: `qid?`, `description?`, `title?` and `work?` (as Treccani or Il Post write them), `rawTopics`, `categories`, `tags`, `concepts`, `linkHashes`, `titleHashes`, `linksCursor?` (a fetch of the links still under way), `status`, `fetchedAt`, `version` |
| `jobs` | `key` + step | enrichment queue: `state`, `attempts`, `notBefore`, `host`, `lastVisit`, `version` |
| `overrides` | `key` | the owner's topic for a page; the owner's name for a cluster; `at?`, when the owner last changed it (a record whose choice was taken away is kept with its `at`, so a merge does not bring the choice back) |
| `removed` | `key` | when the owner removed the page |
| `reading` | `key` | title, url, category, `savedAt`, `readAt?` and `unreadAt?` (marked by hand) |
| `derived` | name | cached graph: positions, cluster ids and names |
| `meta` | name | schema version, settings, import cursors, sync's token, passphrase and Gist (a record of their own, never exported) and how the last sync went, last backup, the enrichment queue's state, concept matches by text |

`visitCount`, `firstVisit` and `lastVisit` are derived from `visits` in the same transaction.

**Duplicate visits.** Two visits to one page within 2 seconds are one visit; the one that knows
its `from` wins. This is what lets live tracking and history import overlap. The rule chains: a
report within 2 seconds of any report of a visit joins it. The visit keeps the earliest time as
`time` and the latest as `until`, so a report that comes later joins it as it would have joined
the reports themselves, and any order of imports gives the same archive. Without the span this
cannot hold: reports at 0, 1.5 and 3 s give one visit or two depending on which came first.

**Removed pages stay removed.** An import skips visits older than the removal. A new live visit
brings the page back with that visit only.

**Links** are stored as 53-bit hashes of normalised titles (a `Float64Array` per page), not as
text. Thousands of pages with hundreds of links each would otherwise be the bulk of the
database, and 32-bit hashes would produce false edges at that size.

## 6. Canonical keys

One page, one key. Keys are used for identity only; `url` keeps an address that opens.

| Site | Key | Rules |
|---|---|---|
| Wikipedia | `wiki:<lang>:<Title>` | `*.m.wikipedia.org` is `*.wikipedia.org`; `/wiki/X` and `/w/index.php?title=X`; percent-decoded, NFC, `_` to space, first letter upper-cased; fragment and query dropped, except an `action=` other than `view`, kept as `?action=<action>` so that an edit form or a history is not the article. **The language is part of the key** |
| Treccani | `treccani:<section>/<slug>` | lower-cased, no trailing slash; the work in `_(…)` is kept |
| Il Post | `ilpost:<yyyy>/<mm>/<dd>/<slug>` | an optional blog prefix before the date is kept |
| Custom | `web:<host>/<path>?<query>` | `www.`, fragment, `utm_*`, `fbclid`, `gclid` dropped; the rest of the query kept, sorted |

Treccani and Il Post keys are paths, percent-decoded and lower-cased, without query or fragment.
Their pages that are not articles are keyed by the whole path: `ilpost:tag/wikipedia`, and
`treccani:` for the home page.

`kind` is `article` for encyclopedia and dictionary entries and for news articles. Home pages,
searches, categories, talk and special pages are `other`: they are recorded, because the owner
wants every page, but the graph and the default list leave them out.

- Wikipedia: `other` when the title has a known namespace prefix (start from v1's
  `WIKI_NS_PREFIXES`), is a main page, or the URL has `action=` other than `view`. When
  enrichment returns a namespace other than 0, that is authoritative.
- Treccani: an entry is exactly `/enciclopedia/<slug>/` or `/vocabolario/<slug>/` whose slug has
  no `_` except the one opening `_(`. `ricerca`, `tag` and category listings are `other`.
  `/magazine/…` articles (their address ends in `.html`) are `article`.
- Il Post: an article is a path with a date and a slug.

## 7. Getting visits in

### 7.1 Live

- `webNavigation.onCommitted`, main frame. Ignore `reload`; on `forward_back` update the tab's
  current page without recording a visit.
- `from` is the page the tab was on, when the transition is `link` or `form_submit`. For a new
  tab it is the current page of `sourceTabId` from `onCreatedNavigationTarget`.
- `onHistoryStateUpdated` covers in-page navigation (Treccani and Il Post are single-page
  apps); a change that keeps the same key is ignored. A change made while the visit's document
  is still loading (MediaWiki's redirect puts the target's address in place this way) is the same
  visit at the new address: same time, same `from`.
- Nothing is recorded while tracking is paused, or on a paused site; a tab on such a page keeps
  no page, so the next visit from it has no `from`.
- The tab's current page is in `storage.session`, so it survives the service worker.
- The title arrives later (`tabs.onUpdated`) and is cleaned of site suffixes.
- Incognito windows are never recorded, even if the owner allows the extension there.

### 7.2 Chrome history

- A single `search` call (section 3), filtered by site in our code, then `getVisits` in groups
  of 50. Subframe and reload transitions are skipped, and so is what live tracking ignores:
  a visit whose page already has an earlier visit with the same referrer (a step back, a section
  jump), and a section address with the referrer "0" on a page already visited with "0".
- `from` comes from `referringVisitId`, when that visit belongs to a recorded page. When another
  visit with the same referrer came after the referrer's page was last visited, the visit is an
  in-page change and comes from that other visit's page. A referrer history does not have gives
  no `from`.
- **Preview first:** pages and visits per site, the date range, how many are already known.
  The owner picks the sites and starts. Progress, Cancel, and a final report: added, already
  there, skipped because removed.
- Writes go in batches; a closed tab leaves a valid archive, and running again completes it.
- **Top-up:** at browser start and once a day, the same import runs from the last cursor. It
  catches what live tracking missed, and pages read on the phone when Chrome sync is on.

### 7.3 Google Takeout

For anything older than Chrome keeps. The owner exports "Chrome" from takeout.google.com and
picks the history JSON. Known shape, from third-party descriptions and **not verified on a
recent export**: an object whose `Browser History` array has `url`, `title`, `time_usec`
(microseconds since 1970) and `page_transition`, in a file called `History.json` or
`BrowserHistory.json`. The reader therefore accepts any top-level array whose entries have `url`
and `time_usec`, parses in a worker as a stream so a file of hundreds of MB does not exhaust
memory, and reports how many entries it could not read. Takeout has no origin for a visit.

### 7.4 v1

- The JSON exported by v1: `pages`, `readingList`, `trackedSites`, `customSites`. One visit per
  page at its `timestamp`, `from` from `parentId`, `userCategory` as an override. v1's
  `visitCount` has no times, so it is kept as a minimum for the displayed count.
- In place: where v2 runs as an update of v1 (same extension id), it reads v1's
  `chrome.storage.local` once, and deletes nothing.

An unpacked extension's id depends on its folder unless the manifest has a `key`. Loading
v2 from its own folder is therefore a *new* extension that cannot see v1's data, and the JSON export is
the real path for the owner. v2's manifest has a fixed `key`, so this cannot happen again.

## 8. Enrichment

A persistent queue turns page keys into `facts`. Each job is idempotent and has a version, so a
better parser can re-run over old pages.

| Step | Source | Gives |
|---|---|---|
| `wiki-meta` | 50 titles per call | canonical title (redirect → alias, records merged), namespace, `qid`, description, raw topics, redirects into the page (→ `titleHashes`) |
| `wiki-links` | `prop=links`, continued | `linkHashes` |
| `treccani` | the entry page | title, work, categories, tags, links to other entries |
| `ilpost` | the article page | title, main category, tags |
| `concept` | Wikipedia titles API | which Wikidata item a Treccani entry or an Il Post tag is |
| `topic-fallback` | Wikidata sitelinks, then the English article, then the per-page model | raw topics for Wikipedia pages without one |

**Manners, which are requirements:** one request at a time per host; at least 1 s between
calls to Wikimedia, 3 s to Treccani and Il Post; `Api-User-Agent` naming the project's public
URL and nothing about the user; `Retry-After` obeyed; exponential backoff from 30 s to 1 day,
at most 6 attempts. Only pages the owner has visited are fetched, never a page found by
following links. A page open in a tab is read from the tab instead of fetched again, after
checking that its `__NEXT_DATA__` belongs to the current URL: in-page navigation leaves the old
one in place.

The queue works in slices that end before the browser's service-worker limits, re-armed by
`chrome.alarms`. The dashboard shows how many pages are waiting, and everything works, less
richly, before they finish.

**Concept matching** is exact or nothing. A Treccani headword or an Il Post tag is looked up as
a title on it.wikipedia, trying the text as given, first letter upper-cased, and every word
capitalised, with redirects resolved; a slug (`dante-alighieri`) is tried as written, then as
the words it stands for. The first hit that has a `qid` and is not a disambiguation page wins:
a Treccani entry takes it as its `qid`, an Il Post article keeps its tags' in `concepts`. What a
text resolves to, "no match" included, is cached by text in `meta`. There is no fuzzy search: a
wrong match draws a confident false line.

## 9. Topics

A closed list, so colours and filters stay stable (the same choice bookmark-curator made: a
fixed set, the owner's word final, nothing silently uncatalogued).

| id | Name | From Wikimedia's topics |
|---|---|---|
| `arts` | Arts & literature | Literature, Linguistics, Visual_arts, Performing_arts, Food_and_drink |
| `media` | Music, film & media | Media.* except Video_games, Internet_culture |
| `thought` | Philosophy & religion | Philosophy_and_religion |
| `history` | History & war | History, Military_and_warfare |
| `society` | Politics & society | Politics_and_government, Society, Education |
| `economy` | Economy & transport | Business_and_economics, Transportation |
| `science` | Science & mathematics | Physics, Chemistry, Mathematics, Space, Earth_and_environment, STEM* |
| `life` | Life & medicine | Biology, Medicine_&_Health |
| `tech` | Technology | Computing, Engineering, Technology, Libraries_&_Information |
| `places` | Places | Geography.* |
| `sports` | Sports & games | Sports, Video_games |

The exact upstream names are to be checked against Wikimedia's documentation; an unknown name is
logged and ignored.

Choosing one topic for a page, first match wins:

1. the owner's override;
2. its own raw topics: the highest score that is at least 0.5, where `places` and `Biography`
   count only if nothing else qualifies (a battle is also "Europe", a composer is also a
   "Biography");
3. the topic of the Wikipedia article with the same `qid`;
4. Il Post's main category or Treccani's `cat1`/`cat2`, through a table in
   `core/topics.ts`;
5. the majority among its neighbours, if at least 3 have a topic and more than half agree;
6. `unsorted`, drawn in grey and counted in the interface.

## 10. The graph

**Nodes are subjects, not URLs.** Pages with the same `qid` are one node: `it:Entropia`,
`en:Entropy` and Treccani's *entropia* are one subject read three times. Its panel lists the
pages. Pages without a `qid` are their own node. Size grows with the number of visits.

**Edges have a type, a weight and a reason.** d = number of `link` edges of a node inside the
archive.

| Type | Meaning | Weight |
|---|---|---|
| `trail` | you went from A to B | `1 + ln(times)`; half if inferred |
| `link` | A's article links to B | 1, or 1.6 if both ways, divided by `sqrt(ln(2 + dA) · ln(2 + dB))` |
| `about` | an Il Post article has a tag that *is* subject B | `1.2 / ln(2 + articles with that tag)` |
| `shared` | two articles share uncommon tags | sum over shared tags of `ln(N/df) / ln(N)`, kept from 0.6 up. Tags on more than 5 % of articles, or on more than 50, are ignored |

The division by degree is what stops "Italia" or "Stati Uniti" from tying everything together.

**Inferred trails.** A visit that came from a link but has no origin (a new tab in history, or
Takeout) gets one when a page visited in the 30 minutes before links to it; the most recent
such page wins. It is computed, never stored, drawn dashed, and described as "probably".

**Pruning.** All `trail` and `about` edges stay. Of `link` and `shared`, an edge stays if it is
among the 6 heaviest of either end. Caps: 10,000 nodes (by visits, then recency) and 60,000
edges (by weight). When a cap applies, the interface says "Showing 10,000 of 14,200 subjects".

**Clusters.** Louvain on the pruned weighted graph with a fixed random seed. A cluster smaller
than 5 joins the neighbour cluster it is most connected to; subjects with no edges are grouped
by topic ("Unconnected · Science"). A cluster is named by its three subjects with the highest
weighted degree inside it, and coloured by its majority topic. Between two builds a cluster
keeps its id, colour and owner-given name when it shares at least 30 % of its members
(Jaccard) with the old one.

All constants are in `graph/params.ts`. The same archive gives the same graph.

## 11. Views

- **Map** (opens first): one bubble per cluster, sized by subjects, named, with lines for the
  connections between clusters. It answers "what have I been reading about?" at a glance.
  Opening a bubble goes to Explore, limited to that cluster.
- **Explore:** the subject graph. Labels appear by importance as you zoom. Hover dims
  everything but the neighbours. Click opens the panel: pages, visits with dates, topic
  (editable), and the connections grouped by type, each with its reason in words: "You opened
  it from *Entropia* 3 times", "*Dante Alighieri* links to it", "Tagged *ucraina*". Filters:
  site, topic, edge type, period, text search that flies to the result. PNG export.
- **Focus:** one subject and its surroundings, one or two steps away, at most 150 nodes.
- **Trails:** visits split into sessions by a 30-minute gap, each drawn as the tree of what led
  to what, newest first.
- **Library:** every page in a virtualised table: search, sort, filters by site, topic and
  period, "show other pages", topic override, removal with Undo, adding a list of URLs.
- **Reading list**, **Import**, **Settings** (sites, pause, online lookups, theme, backup,
  sync, delete everything).
- **Popup:** this page's status, visits and topic, add to reading list, pause, open the
  dashboard.

Every view has an empty state that says what to do next, and an error in one view leaves the
others working. The graph is never the only way to reach something: Library lists the same data
for keyboard and screen-reader users.

## 12. Speed and robustness

- Building, clustering and layout run in one dedicated worker, from its own bundled file (the
  layout library's own worker is built from a Blob, which we avoid so the extension does not
  depend on each browser's policy for that). The page receives transferable arrays.
- First layout: clusters are placed first, pages around their cluster, so the picture is usable
  at once; ForceAtlas2 refines it and the page shows progress about four times a second.
- Positions are saved. Opening again draws them directly; new subjects start at the average of
  their neighbours and get a short refinement, so the map does not reshuffle under the owner.
- The worker can be cancelled. A crash in it shows a message with Retry.
- A lost WebGL context is restored; without WebGL the view says so and offers the Library.

**Budgets**, asserted in the end-to-end tests on the synthetic archive of 10,000 subjects and
60,000 edges, on the owner's machine:

| What | Budget |
|---|---|
| Graph visible, with saved positions | 2.5 s |
| Something usable visible, with no saved positions | 5 s |
| Median frame while panning | 33 ms |
| Longest main-thread task while opening and laying out | 500 ms |
| Importing 20,000 history entries, 5,000 of them on our sites | 15 s |
| Library: typing in search to results | 150 ms |
| Recording one live visit with 100,000 in the archive | 50 ms |

Opening and closing the graph 20 times must not grow the heap by more than 20 %.

## 13. Backup and sync

- **Export:** one JSON file with the archive (pages, visits, aliases, overrides, removed,
  reading list, settings without secrets) and a format version. Import merges.
- **Merge** is the same function for import and sync: visits are united under the 2-second rule,
  removals and overrides are settled by time, newest wins. Merging twice, or in either order,
  gives the same archive.
- **Sync (GitHub Gist):** pull, merge, push. It now carries a browsing history, and a secret
  Gist is readable by anyone with the link, so the content is **always encrypted** with a
  passphrase (PBKDF2-SHA-256, AES-GCM through WebCrypto) after gzip. It is split into files
  below 900 kB, and `truncated` is handled. A manifest, written last, names the parts with their
  size and hash, so a push stopped half-way is never read as whole; if another device pushed
  between this one's pull and its push, sync merges again before it writes the manifest. Nothing
  is pushed when the Gist already holds the archive. The token and passphrase stay on the device
  and are never exported or logged. v1's Gist is left untouched.

## 14. Privacy and permissions

- Everything stays in the browser. The only requests are: titles to Wikimedia, visited entries
  to Treccani and visited articles to Il Post (section 8), and the encrypted archive to GitHub
  if sync is on. Settings has one switch that turns all lookups off, and says in plain words
  what each sends. No analytics.
- `permissions`: `history`, `webNavigation`, `tabs`, `storage`, `unlimitedStorage`, `alarms`.
- `host_permissions`: `*.wikipedia.org`, `www.wikidata.org`, `api.wikimedia.org`,
  `www.treccani.it`, `www.ilpost.it`, `api.github.com`, `gist.githubusercontent.com`. v1's
  `<all_urls>` goes away: custom sites need only `webNavigation` and `tabs`.
- One content script, on `www.treccani.it` and `www.ilpost.it` only, which hands a page's
  `__NEXT_DATA__` to the service worker when asked, so that a page open in a tab is not fetched
  again (section 8). It never changes the page.
- Page content and titles are untrusted text: never inserted as HTML.

## 15. Tests

- **Unit** (Vitest, Node, `fake-indexeddb`): `core`, `db`, `import`, `enrich` parsers, `graph`.
- **End to end** (Playwright, the built extension, bundled Chromium, headless): a local server
  plays every site (section 3) from synthetic fixtures. A request to any other host fails the
  test.
- **Fixtures are invented.** They copy the structure of the real pages and API replies, not
  their articles. Nobody's real history is ever a fixture.
- `tests/fixtures/archive.ts` generates archives of any size from a seed.

## 16. Out of scope

Full-text storage of articles, suggestions of unread pages, AI summaries, a mobile app, Safari,
publishing to the extension stores, and reading Chrome's `History` file from disk.
