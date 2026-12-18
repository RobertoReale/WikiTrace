// Bundled by dashboard.spec.ts and run in the dashboard page: mounts the dashboard's own shell
// again, in place of the one the page started, with two views that fail, one while rendering
// and one when its read of the archive fails, and exposes the toast and confirm functions. Not
// part of the extension's build, which carries no test hook.

import { useArchive } from '../../src/ui/archive';
import { mountDashboard } from '../../src/ui/app';
import { confirmAction, type ConfirmOptions } from '../../src/ui/confirm';
import { startRouter } from '../../src/ui/router';
import { showToast } from '../../src/ui/toasts';
import { VIEWS } from '../../src/ui/views';

export interface DashboardHarness {
  /** Asks, and keeps the answer in `answers` once given. */
  confirm(options: ConfirmOptions): void;
  answers: boolean[];
  /** Shows a toast with an action that counts its runs in `actions`. */
  toast(text: string, action: string): void;
  actions: number;
}

function Explode(): never {
  throw new Error('Explore broke on purpose');
}

function FailingRead() {
  useArchive(['pages'], () => Promise.reject(new Error('Library could not read on purpose')));
  return <p>Never shown</p>;
}

const old = document.getElementById('app');
const fresh = document.createElement('div');
fresh.id = 'app';
old?.replaceWith(fresh);
startRouter();
mountDashboard(fresh, { ...VIEWS, explore: Explode, library: FailingRead });

const harness: DashboardHarness = {
  answers: [],
  actions: 0,
  confirm(options) {
    void confirmAction(options).then((answer) => harness.answers.push(answer));
  },
  toast(text, action) {
    showToast(text, {
      action: {
        label: action,
        run: () => {
          harness.actions += 1;
        },
      },
    });
  },
};
(globalThis as unknown as { dashboardHarness: DashboardHarness }).dashboardHarness = harness;
