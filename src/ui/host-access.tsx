// The notice shown while the browser keeps WikiTrace from a site it needs (src/ui/hosts.ts):
// what is blocked and what waits for it, and a button that asks for access again. It disappears
// when access is given, from this button or from the browser's own settings.

import { signal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import { maybe } from '../background/optional';
import { WAKE_QUEUE } from '../db/jobs';
import { askForHosts, hostAccessText, missingHosts, type PermissionsArea } from './hosts';
import { showFailure } from './toasts';

const missing = signal<readonly string[]>([]);

function permissionsArea(): PermissionsArea | undefined {
  return maybe(chrome, 'permissions');
}

function update(found: readonly string[]): void {
  const before = missing.value.length;
  missing.value = found;
  // Lookups that failed for want of access wait for the queue's next look; it looks now.
  if (found.length < before) chrome.runtime.sendMessage({ type: WAKE_QUEUE }).catch(() => undefined);
}

export function HostAccess() {
  useEffect(() => {
    const area = permissionsArea();
    const check = (): void => {
      missingHosts(area).then(update, (error: unknown) => {
        console.error('WikiTrace: reading the site permissions failed', error);
      });
    };
    check();
    area?.onAdded?.addListener(check);
    area?.onRemoved?.addListener(check);
    return () => {
      area?.onAdded?.removeListener(check);
      area?.onRemoved?.removeListener(check);
    };
  }, []);

  const area = permissionsArea();
  const blocked = missing.value;
  if (area === undefined || blocked.length === 0) return null;
  return (
    <section class="host-access" aria-label="Site access">
      <span>{hostAccessText(blocked)}</span>
      <button
        type="button"
        class="btn-primary"
        onClick={() => {
          askForHosts(area, blocked).then(update, (error: unknown) => {
            showFailure('Access to the sites could not be asked for', error, 'Allow it in the browser’s settings for add-ons.');
          });
        }}
      >
        Allow access
      </button>
    </section>
  );
}
