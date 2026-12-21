import { defineConfig } from '@playwright/test';

// The tests load the built extension from build/chrome: run `npm run build` first.
export default defineConfig({
  testDir: 'tests/e2e',
  outputDir: 'test-results',
  reporter: 'list',
  // Each test starts its own browser with the extension; one at a time keeps them independent.
  workers: 1,
  fullyParallel: false,
  forbidOnly: true,
  retries: 0,
  timeout: 60_000,
  // The timing suite of BRIEF.md section 12 runs alone, by `npm run perf` (playwright.perf.config.ts):
  // on the owner's loaded machine its numbers move with the free memory, and would block merges on
  // load rather than on code (decision 5.6). Every assertion in it stays as written.
  testIgnore: '**/performance.spec.ts',
});
