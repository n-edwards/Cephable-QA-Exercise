import { defineConfig } from '@playwright/test';

/**
 * One runner for everything (UI, HTTP API, AI evals).
 * workers = 1: Cephable enforces a single app instance and we share one GPU
 * slot for the on-device models, so suites must not overlap.
 */
export default defineConfig({
  testDir: './tests',
  timeout: 180_000,          // model load + inference are slow on first run
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  outputDir: 'test-results',
});
