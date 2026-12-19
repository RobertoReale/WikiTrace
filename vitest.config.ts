import { defineConfig } from 'vitest/config';

/** Unit test files that assert how long something takes, against a budget of PLAN.md. */
const TIMED = ['tests/unit/archive.test.ts', 'tests/unit/graph-budget.test.ts'];

export default defineConfig({
  test: {
    environment: 'node',
    // Tests that generate 20,000 addresses or a whole archive check results, not speed: under
    // memory pressure they passed 5 s, the default. Speed is asserted where it is a budget.
    testTimeout: 30_000,
    projects: [
      { extends: true, test: { name: 'unit', include: ['tests/unit/**/*.test.ts'], exclude: TIMED, sequence: { groupOrder: 0 } } },
      // Run after every other file has finished, so a budget measures the code and not the other
      // workers: with all files at once, the `large` archive's 1 s build took over 5 s on a
      // 20-core machine, before and after task 3.6 alike.
      { extends: true, test: { name: 'timed', include: TIMED, sequence: { groupOrder: 1 } } },
    ],
  },
});
