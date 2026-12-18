import { defineConfig } from '@playwright/test';

// Runs only the probes: tests that are meant to fail. bench.spec.ts runs them in a child
// Playwright and checks that they fail, and why. The main run does not collect them, because
// their names do not end in .spec.ts.
export default defineConfig({
  testDir: '.',
  testMatch: '*.probe.ts',
  outputDir: '../../../test-results/probe',
  workers: 1,
  retries: 0,
  timeout: 60_000,
});
