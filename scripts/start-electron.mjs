import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { brandConfig } from './brand-config.cjs';

const require = createRequire(import.meta.url);
const result = spawnSync(require('electron'), [brandConfig().appRoot, ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: { ...process.env, MIHOME_DEV_ROOT: process.cwd() },
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
