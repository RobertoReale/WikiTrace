import { defineConfig } from '@playwright/test';
import base from './playwright.config';

// `npm run perf`: the timing suite of BRIEF.md section 12, tests/e2e/performance.spec.ts, alone,
// which `npm run e2e` leaves out (decision 5.6). Run `npm run build` first; the numbers go into
// docs/performance.md.
export default defineConfig({
  ...base,
  testIgnore: [],
  testMatch: '**/performance.spec.ts',
});
