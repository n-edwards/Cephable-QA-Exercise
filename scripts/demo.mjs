#!/usr/bin/env node
/**
 * Demo runner: the UI + Automate API preview, always paced so a screen
 * recording is followable. Set DEMO_DELAY_MS to override the pacing.
 */
import { spawnSync } from 'node:child_process';

if (!process.env.DEMO_DELAY_MS) process.env.DEMO_DELAY_MS = '1800';

const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: true });
  process.exitCode = r.status ?? 1;
  return r.status === 0;
};

const ok = run('npx playwright test tests/ui.spec.ts tests/automate-api.spec.ts');
if (ok) run('npx playwright show-report');
