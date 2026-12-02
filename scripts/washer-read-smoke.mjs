import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { _electron } from 'playwright';
import { waitForSnapshot } from './snapshot-test-utils.mjs';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
assert.ok(process.env.MIHOME_TEST_DATA_DIR, 'Use an isolated read-only test profile');
const executable = process.argv.find((arg) => arg.startsWith('--executable='))?.slice(13);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const app = await _electron.launch({
  executablePath: executable ?? require('electron'),
  args: executable ? [] : [project],
  cwd: project,
  env,
  timeout: 30000,
});
try {
  const page = await app.firstWindow();
  await waitForSnapshot(
    page,
    (s) => s.mode === 'live' && Boolean(s.account),
    'authenticated washer account',
  );
  const device = await page.evaluate(async () => {
    const state = await window.mihome.refresh();
    const washer = state.devices.find((d) => d.model === 'mibx2.washer.t19');
    return washer ? window.mihome.getDevice(washer.did) : null;
  });
  assert.ok(device?.online);
  const state = device.properties.find((p) => p.name === 'status' && p.status === 'ok');
  assert.equal(
    state?.values?.find((v) => v.value === state.value)?.description,
    '工作中',
    'This live check requires the washer to be working',
  );
  const stop = device.actions.find((a) => a.name === 'stop-washing');
  assert.ok(stop && stop.siid === 2 && stop.aiid === 3);
  await page.locator('.sidebar .nav-item').filter({ hasText: /^首页/ }).click();
  const tile = page.locator('.home-status-tile.status-washer');
  await tile.waitFor();
  assert.match(await tile.innerText(), /1 台运行中/);
  await tile.click();
  await page.locator('.drawer-device-row').filter({ hasText: device.name }).click();
  const notice = page.locator('.washer-running-notice');
  await notice.waitFor();
  assert.match(await notice.innerText(), /正在运行/);
  assert.match(await notice.innerText(), /预计剩余/);
  assert.match(await notice.innerText(), /预计结束时间/);
  const row = page.locator('.washer-operation-row');
  assert.equal(await row.getByRole('button', { name: '暂停', exact: true }).count(), 1);
  assert.equal(await row.getByRole('button', { name: '停止运行', exact: true }).count(), 1);
  if (process.env.MIHOME_SCREENSHOTS_DIR) {
    await mkdir(process.env.MIHOME_SCREENSHOTS_DIR, { recursive: true });
    await page.locator('.detail-drawer').screenshot({
      path: path.join(process.env.MIHOME_SCREENSHOTS_DIR, '真实洗衣机-运行提醒与暂停停止.png'),
    });
  }
  console.log(
    JSON.stringify({
      passed: true,
      realWorkingWasher: true,
      homeRunningTile: true,
      topRunningNotice: true,
      remainingAndFinish: true,
      publishedStopAction: true,
      deviceWrites: 0,
    }),
  );
} finally {
  await app.close();
}
