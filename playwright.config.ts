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
});
