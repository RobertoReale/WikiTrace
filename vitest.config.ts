import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
    // Tests that generate 20,000 addresses or a whole archive check results, not speed: under
    // memory pressure they passed 5 s, the default. Speed is asserted where it is a budget.
    testTimeout: 30_000,
  },
});
