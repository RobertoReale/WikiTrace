# Privacy

WikiTrace 2 keeps a history of what you read. This page says where that history is kept, every
request the extension makes and what each one carries, and why it asks for each permission. It
describes version 2.0.0 (BRIEF.md section 14), and each claim names the code it was checked
against.

## Where your data is

Everything stays in your browser, in the IndexedDB database `wikitrace` that belongs to the
extension: the pages and visits, what the lookups learnt about each page, your topics, group
names and removals, the reading list, your sites and the settings (`src/db/schema.ts`). The page
each tab shows is kept in the browser's session storage, so that a visit's origin survives the
browser stopping the extension's background script (`src/background/tracking.ts`). There is no
account, no server of WikiTrace's, and no analytics: only two files in `src/` call `fetch`, the
lookups' and sync's, and a unit test fails if another one does (`tests/unit/network.test.ts`).

Nothing is recorded in an incognito window, even if you allow the extension there, nor while
tracking is paused, nor on a site you paused.

## The only requests

**Online lookups**, to learn what the pages you visited are about. They are on by default, and
one switch turns them all off: **Look pages up online** under the dashboard's header, the same
setting as **Send lookups to Wikimedia, Treccani and Il Post** in Settings. Settings also lists,
in plain words, what each one sends (`src/ui/settings/lookups.tsx`). Turned off, nothing is sent,
and pages keep what was learnt before.

| To | What is sent |
|---|---|
| Wikipedia, the editions you read (`*.wikipedia.org`) | The titles of the articles you visited, up to 50 in one request, to learn each one's Wikidata item, description, topics and redirects; then, one article at a time, the title again, to learn which of the pages you visited it links to. |
| Wikidata and Wikimedia's topic service (`www.wikidata.org`, `en.wikipedia.org`, `api.wikimedia.org`) | For an article you visited whose topic is still unknown: its Wikidata item, then its English title or its own title, to find its topic. |
| Treccani (`www.treccani.it`) | The address of each entry you visited, the same request as opening it, to read its headword, work, categories and tags. |
| Il Post (`www.ilpost.it`) | The address of each article you visited, the same request as opening it, to read its headline, category and tags. |
| Italian Wikipedia (`it.wikipedia.org`) | The headwords of the Treccani entries and the tags of the Il Post articles you visited, as titles, to find the subject each names. |

- **Only pages you visited** are looked up, never a page found by following links.
  `tests/e2e/journey.spec.ts` checks every request a new owner's first session makes against the
  pages visited.
- **Nothing about you** goes with a request: no cookies (`credentials: 'omit'`), no referrer
  (`referrerPolicy: 'no-referrer'`), and to Wikimedia only the header
  `Api-User-Agent: WikiTrace/2 (https://github.com/RobertoReale/WikiTrace)`, which names the
  project as Wikimedia asks (`src/enrich/http.ts`). Only HTTPS, and only to the hosts above:
  an address outside them is refused before it is sent.
- **Slowly**: one request at a time per site, at least a second apart for Wikimedia and three
  seconds for Treccani and Il Post. A server that answers "too many requests" is left alone for
  as long as it asks (`src/background/queue.ts`).
- **A page already open** on Treccani or Il Post is read from its tab instead of being fetched
  again: a content script on those two sites only (`tab-reader.js`, built from
  `src/enrich/tab-reader.ts`) hands the page's `__NEXT_DATA__` to the extension when asked. It
  never changes the page.

**Sync**, only if you turn it on in Settings, to `api.github.com` (and to
`gist.githubusercontent.com` for a file GitHub's API cut short), with the GitHub token you gave
(`src/background/sync.ts`). The archive goes to a secret Gist **encrypted**: compressed, then
sealed with AES-GCM under a key derived from your passphrase with PBKDF2-SHA-256
(`src/core/crypto.ts`), then cut into files below 900 kB. What GitHub, and anyone with the
Gist's address, can read is:

- the Gist's description, "WikiTrace sync: an archive encrypted with a passphrase";
- a manifest, `wikitrace-sync.json`, with its format, a revision, the key derivation's salt and
  iterations, the cipher's IV, and the name, size and SHA-256 of each part;
- the parts, encrypted. Their names hold the time they were written, so the times of your syncs
  can be read, and their sizes give the archive's size.

Your titles, addresses and visits cannot be read there without the passphrase; a unit test
uploads an archive and looks for its titles, addresses and keys in what was sent, with the
compression and base64 undone (`tests/unit/sync.test.ts`). The token and the passphrase stay in
this browser: never in a backup, never synced, never logged. **Turn sync off** deletes them
from the browser; the Gist stays on GitHub until you delete it there. Version 1's Gist is never
touched.

**Nothing else.** Links in the dashboard (a page in the Library, the Reading list, Trails or a
subject's panel; takeout.google.com on the Import tab) open in a new tab only when you click
them, without a referrer.

## Files you save

**Download a backup** in Settings saves the whole archive and the settings as one JSON file,
**not encrypted**, without the token and the passphrase (`src/core/backup.ts`). Keep it where
you would keep your browsing history. Imports (a backup, a Google Takeout file, version 1's
export) are read in the browser and never sent anywhere.

## Permissions

| Permission | Why |
|---|---|
| `webNavigation` | To see the pages you open, and which page you came from, a link opened in a new tab included. |
| `tabs` | To read a tab's title and address, and whether it is in an incognito window; and to ask a Treccani or Il Post tab for the page it shows. |
| `history` | To import Chrome's history when you ask, and to top it up at browser start and once a day. |
| `storage` | To keep each tab's current page in session storage, and to read version 1's data once where version 2 is installed over it. |
| `unlimitedStorage` | So that an archive of years is not cut short by the browser's quota. |
| `alarms` | To wake the lookups' queue, the daily top-up and the daily sync. |

Host access (`host_permissions`): `*.wikipedia.org`, `www.wikidata.org`, `api.wikimedia.org`,
`www.treccani.it` and `www.ilpost.it` for the lookups above, and `api.github.com` and
`gist.githubusercontent.com` for sync (`src/manifest.json`). There is no access to every site,
as version 1 had (`<all_urls>`): the sites you add are recorded through `webNavigation` and
`tabs` alone, and nothing is ever sent to them. If you refuse a host, the dashboard says what
waits for it and offers **Allow access**.

In Firefox the manifest declares that the add-on collects no data
(`data_collection_permissions: none`).

## Deleting

**Delete everything** in Settings empties the archive after you type a word, and offers a
backup first. Removing the extension from the browser deletes its storage. A Gist made by sync
stays on GitHub until you delete it there.
