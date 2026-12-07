import { brandConfig } from './brand-config.cjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright';
import { waitForSnapshot } from './snapshot-test-utils.mjs';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const override = process.argv.find((arg) => arg.startsWith('--executable='))?.slice(13);
assert.ok(
  process.env.MIHOME_TEST_DATA_DIR,
  'Use an isolated profile with a confirmed test session',
);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const application = await _electron.launch({
  executablePath:
    override ?? path.join(project, `${brandConfig().release}/win-unpacked/MiHome-Windows.exe`),
  args: [],
  env,
  timeout: 30000,
});
try {
  const page = await application.firstWindow();
  await waitForSnapshot(
    page,
    (state) => state.mode === 'live' && Boolean(state.account),
    'confirmed session restored',
  );
  const result = await page.evaluate(() => window.mihome.refresh());
  assert.equal(result.mode, 'live');
  assert.equal(await page.locator('.login-modal').count(), 0);
  console.log(
    JSON.stringify({
      passed: true,
      sessionRestored: true,
      homes: result.homes.length,
      devices: result.devices.length,
      errors: result.notices.filter((n) => n.level === 'error').length,
    }),
  );
} finally {
  await application.close();
}
