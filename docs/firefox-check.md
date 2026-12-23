# Checking WikiTrace 2 in Firefox

Playwright cannot load an extension into Firefox, so the end-to-end tests run only in Chromium
(PLAN.md task 7.2). This is the check to do by hand in Firefox before a release. It takes about
twenty minutes and needs Firefox 153 or later on the desktop, in a profile made for it: in
`about:profiles` press **Create a New Profile**, then **Launch profile in new browser**. Never
use the profile you read with, because the check imports its history.

Each step says what to do, then what you should see. If a step fails, stop and write down the
step, what you saw, and what the Browser Console (Ctrl+Shift+J) and the add-on's console
(**Inspect** in `about:debugging`) said.

1. **Version 1 first.** Version 1 is in git history up to commit `13ca5b3`: in the repository run
   `git worktree add --detach ../wikitrace-v1 13ca5b3` (remove it afterwards with
   `git worktree remove ../wikitrace-v1`). In the new profile open
   `about:debugging#/runtime/this-firefox`, press **Load Temporary Add-on…** and choose the
   manifest at the top of `../wikitrace-v1`. Open
   `https://it.wikipedia.org/wiki/Roma`.
   *You should see* WikiTrace 1.4.0 listed with the id `wikitrace@robertoreale.dev`, and Roma
   in version 1's dashboard.

2. **Version 2 updates it in place.** In the repository run `npm ci`, then
   `node scripts/build.mjs --out ../wikitrace-firefox-check` (a folder the tests never
   rewrite). Press **Load Temporary Add-on…** again and choose
   `../wikitrace-firefox-check/firefox/manifest.json`.
   *You should see* one WikiTrace, now 2.0.0, with the same id and no warning under it. It
   replaced version 1 instead of sitting beside it. Open its dashboard from the toolbar
   button's popup: Roma is in the Library, imported from version 1. **Inspect** shows a
   console with no error.

3. **Refused site access, and Allow access.** Open `about:addons`, then WikiTrace, then
   **Permissions**. Turn off the access to the wikipedia.org sites and reload the dashboard.
   *You should see* under the status line: "The browser does not let WikiTrace reach
   wikipedia.org. Your visits are still recorded, but looking up the pages you read there waits
   until you allow access." and an **Allow access** button. Press it: Firefox asks for the
   permission. Allow it, and the notice goes without a reload.

4. **Live tracking.** In a new tab, open `https://it.wikipedia.org/wiki/Milano`, then follow a
   link in the article to another article.
   *You should see* the toolbar button change after each page, and both pages in the
   dashboard's Library after a reload. In Trails, today's session has the second page after
   Milano.

5. **A redirect is one visit.** Open `https://en.wikipedia.org/wiki/UK`. It redirects to United
   Kingdom, and Wikipedia rewrites the address while the page loads.
   *You should see*, once the status line shows no lookup waiting, one page United Kingdom with
   one visit in the Library, and no page named UK. Firefox 153 is the minimum for this: the
   rewritten address is recognised as the same visit by its `documentId`.

6. **The background stops and wakes.** Close the add-on's **Inspect** window if it is open: an
   open console keeps the background page alive. In `about:config`, read
   `extensions.background.idle.timeout` (30000 ms by default) and wait that long without using
   WikiTrace. Then, on Milano, open a link in a new tab (middle click).
   *You should see* the new page in the Library, and in Trails after Milano. The page each tab
   shows lives in `storage.session`, so the link's origin survives the background page being
   unloaded.

7. **Importing history.** On the Import tab press **Scan Chrome's history**. The button
   reads Firefox's history here, despite its name.
   *You should see* a preview per site with the pages of steps 4 to 6 as already known, and
   nothing written until **Import the chosen sites**. Press it: the report says what was added and
   what was already there, and the counts in the header do not double.

8. **Lookups.** Wait about a minute with the dashboard open.
   *You should see* the status line count the waiting lookups down to none, with no "lookups
   failed". In Explore, Milano's panel has a topic and a description.

9. **Graph and views.** Open Explore, Focus (on Milano), Map, Trails, Reading list and Settings
   in turn, then switch the theme in the header.
   *You should see* each view draw without an error, and the graph drawn in both themes. In
   Explore, **Save as PNG** saves a picture with the topics' colours.

10. **Reload.** In `about:debugging` press **Reload** under WikiTrace, as an update does, then
    open the dashboard from the toolbar button's popup.
    *You should see* the same archive as before, with the counts in the header unchanged, and
    no first-run Import tab. Visit one more page: it is recorded.

When all ten pass, add a line at the end of this file with the date, the Firefox version and
"passed". If a step failed, write what failed instead.
