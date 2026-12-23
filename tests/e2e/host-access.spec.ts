// The notice of sites the browser does not let WikiTrace reach (PLAN.md task 7.2), in the built
// extension. Firefox lets the owner refuse host permissions and Chrome lets them withhold site
// access, but neither can be made to from a test: Chromium answers `permissions.remove` of a
// manifest host with "You cannot remove required permissions". So an init script stands in for
// that browser policy, in `chrome.permissions` only: GitHub's API is refused, and `request`
// grants it and fires `onAdded`, as the browser does when the owner says yes. Everything else is
// the dashboard as built.

import { expect, test } from './harness';

test('the dashboard says which sites are blocked and what waits for them, and asks again', async ({ context, extensionId }) => {
  const page = await context.newPage();
  await page.addInitScript(() => {
    const permissions = chrome.permissions;
    const blocked = new Set(['https://api.github.com/*']);
    const added: (() => void)[] = [];
    const asked: string[][] = [];
    Object.assign(globalThis, { askedOrigins: asked });
    Object.defineProperty(chrome, 'permissions', {
      value: {
        contains: async (query: { origins: string[] }) => (await permissions.contains(query)) && query.origins.every((origin) => !blocked.has(origin)),
        request: (query: { origins: string[] }) => {
          asked.push(query.origins);
          for (const origin of query.origins) blocked.delete(origin);
          for (const listener of added) listener();
          return Promise.resolve(true);
        },
        onAdded: { addListener: (listener: () => void) => added.push(listener), removeListener: () => undefined },
        onRemoved: permissions.onRemoved,
      },
    });
  });
  await page.goto(`chrome-extension://${extensionId}/dashboard.html#/library`);

  const notice = page.getByRole('region', { name: 'Site access' });
  await expect(notice).toHaveText(
    'The browser does not let WikiTrace reach api.github.com. Your visits are still recorded, but syncing with GitHub waits until you allow access.Allow access',
  );
  await notice.getByRole('button', { name: 'Allow access' }).click();
  await expect(notice).toHaveCount(0);
  // It asked for what was missing, and nothing else.
  expect(await page.evaluate(() => (globalThis as unknown as { askedOrigins: string[][] }).askedOrigins)).toEqual([['https://api.github.com/*']]);
});

test('with every host granted, there is no notice', async ({ context, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/dashboard.html#/library`);
  await expect(page.getByRole('heading', { name: 'Library', exact: true })).toBeVisible();
  // The check reads the browser's permissions: wait for its answer before looking for the notice.
  const missing = await page.evaluate(async () => {
    const hosts = (chrome.runtime.getManifest() as { host_permissions: string[] }).host_permissions;
    const granted = await Promise.all(hosts.map((origin) => chrome.permissions.contains({ origins: [origin] })));
    return hosts.filter((_, i) => granted[i] !== true);
  });
  expect(missing).toEqual([]);
  await expect(page.getByRole('region', { name: 'Site access' })).toHaveCount(0);
});
