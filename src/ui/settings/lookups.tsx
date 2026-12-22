// Online lookups in Settings (BRIEF.md sections 8 and 14, PLAN.md task 6.5): the one switch that
// turns them all off, the same setting as the switch over every view (src/ui/lookups.tsx), and what
// each lookup sends, in plain words.

import type { Settings } from '../../core/settings';
import { WAKE_QUEUE } from '../../db/jobs';
import { saveSettings } from '../../db/settings';
import { archive } from '../archive';
import { showToast } from '../toasts';

/** What each lookup sends, to whom, and why: the only requests WikiTrace makes. */
export const WHAT_IS_SENT: readonly { to: string; sends: string }[] = [
  {
    to: 'Wikipedia (the editions you read)',
    sends:
      'the titles of the articles you visited, up to 50 in one request, to learn each one\'s Wikidata item, description, topics and redirects; then, one article at a time, the title again, to learn which of the pages you visited it links to.',
  },
  {
    to: 'Wikidata and Wikimedia\'s topic service (www.wikidata.org, en.wikipedia.org, api.wikimedia.org)',
    sends: 'for an article you visited whose topic is still unknown: its Wikidata item, then its English title or its own title, to find its topic.',
  },
  {
    to: 'Treccani (www.treccani.it)',
    sends: 'the address of each entry you visited, the same request as opening it, to read its headword, work, categories and tags. An entry open in a tab is read from the tab instead.',
  },
  {
    to: 'Il Post (www.ilpost.it)',
    sends: 'the address of each article you visited, the same request as opening it, to read its headline, category and tags. An article open in a tab is read from the tab instead.',
  },
  {
    to: 'Italian Wikipedia (it.wikipedia.org)',
    sends: 'the headwords of Treccani entries and the tags of Il Post articles you visited, as titles, to find the subject each names.',
  },
];

export function LookupsSection({ settings }: { settings: Settings }) {
  return (
    <section class="settings-section" aria-labelledby="settings-lookups">
      <h3 id="settings-lookups">Online lookups</h3>
      <label class="settings-switch">
        <input
          type="checkbox"
          checked={settings.lookups}
          onChange={(event) => {
            const lookups = event.currentTarget.checked;
            void archive()
              .then((db) => saveSettings(db, { lookups }))
              .then(() => {
                // A worker that is not running is started, and looks at the queue.
                if (lookups) chrome.runtime.sendMessage({ type: WAKE_QUEUE }).catch(() => undefined);
              })
              .catch((error: unknown) => {
                showToast(`Changing online lookups did not work: ${error instanceof Error ? error.message : String(error)}`, { kind: 'error' });
              });
          }}
        />{' '}
        Send lookups to Wikimedia, Treccani and Il Post
      </label>
      <p class="muted">
        {settings.lookups
          ? 'On: WikiTrace learns what the pages you visit are about, and how they are connected. These are the only requests it makes:'
          : 'Off: nothing is sent, and pages keep what was learnt before. When on, these are the only requests WikiTrace makes:'}
      </p>
      <ul class="settings-sent" aria-label="What each lookup sends">
        {WHAT_IS_SENT.map((item) => (
          <li key={item.to}>
            <strong>{item.to}</strong>: {item.sends}
          </li>
        ))}
      </ul>
      <p class="muted">
        Only pages you visited are looked up, never a page found by following links. A request carries nothing about you: no cookies, no
        referrer, and to Wikimedia only WikiTrace's name and public page. One request at a time per site, a second apart for Wikimedia,
        three for Treccani and Il Post.
      </p>
    </section>
  );
}
