// Meant to fail: it asks for a page on a host that no fixture serves. Nothing in the test
// itself fails; the bench must fail it. bench.spec.ts runs it and checks that it does.

import { test } from '../harness';

test('opens a page on a host the bench does not serve', async ({ context }) => {
  const page = await context.newPage();
  await page.goto('https://unlisted.example/');
});
