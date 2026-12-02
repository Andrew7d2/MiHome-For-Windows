import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdir } from 'node:fs/promises';
import { _electron } from 'playwright';
import { waitForSnapshot } from './snapshot-test-utils.mjs';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
assert.ok(
  process.env.MIHOME_TEST_DATA_DIR,
  'Use an isolated profile with a confirmed test session',
);
const executable = process.argv.find((arg) => arg.startsWith('--executable='))?.slice(13);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const application = await _electron.launch({
  executablePath: executable ?? require('electron'),
  args: executable ? [] : [project],
  cwd: project,
  env,
  timeout: 30_000,
});
try {
  const page = await application.firstWindow();
  await waitForSnapshot(
    page,
    (state) => state.mode === 'live' && Boolean(state.account),
    'confirmed session restored',
  );
  const snapshot = await page.evaluate(() => window.mihome.refresh());
  const points = await page.evaluate(() => window.mihome.energyHistory(40));
  assert.equal(snapshot.mode, 'live');
  assert.equal(await page.locator('.login-modal').count(), 0);
  assert.ok(
    points.every(
      (point) =>
        Number.isFinite(point.at) &&
        Number.isFinite(point.kwh) &&
        point.kwh >= 0 &&
        ['cloud', 'local'].includes(point.source),
    ),
  );
  const metering = snapshot.devices
    .map((device) => ({
      model: device.model,
      online: device.online,
      fields: device.properties
        .filter(
          (property) =>
            /^(electric-power|power|power-load|active-power|power-consumption|electric-energy|electricity|total-electricity|voltage|electric-voltage|electric-current|current)$/.test(
              property.name,
            ) &&
            property.format !== 'bool' &&
            !property.values?.length,
        )
        .map((property) => ({
          name: property.name,
          unit: property.unit ?? 'none',
          status: property.status,
        })),
      cloudDays: new Set(
        points
          .filter((point) => point.did === device.did && point.source === 'cloud')
          .map((point) => new Date(point.at).toLocaleDateString('sv-SE')),
      ).size,
      localDays: new Set(
        points
          .filter((point) => point.did === device.did && point.source === 'local')
          .map((point) => new Date(point.at).toLocaleDateString('sv-SE')),
      ).size,
    }))
    .filter((device) => device.fields.length || device.cloudDays || device.localDays);
  if (process.env.MIHOME_SCREENSHOTS_DIR) {
    const folder = process.env.MIHOME_SCREENSHOTS_DIR;
    await mkdir(folder, { recursive: true });
    await page.locator('.sidebar .nav-item').filter({ hasText: /^电量/ }).first().click();
    await page.locator('.energy-device').first().waitFor();
    await page.waitForFunction(
      () => document.querySelector('.energy-metrics')?.getAttribute('aria-busy') === 'false',
    );
    assert.equal(await page.locator('.energy-device').count(), metering.length);
    await page
      .locator('.energy-metrics')
      .screenshot({ path: path.join(folder, '真实家庭-用电概览.png') });
    await page
      .locator('.energy-devices')
      .screenshot({ path: path.join(folder, '真实家庭-全部计量设备.png') });
    await page
      .locator('.energy-distribution')
      .screenshot({ path: path.join(folder, '真实家庭-用电分布.png') });
    const trend = page.locator('.history-panel');
    await trend.getByRole('combobox', { name: '选择历史属性', exact: true }).click();
    assert.equal(
      await page
        .getByRole('listbox', { name: '选择历史属性', exact: true })
        .getByRole('option')
        .count(),
      metering.length,
    );
    const firstDevice = snapshot.devices.find((device) =>
      points.some((point) => point.did === device.did),
    );
    if (firstDevice) {
      await page
        .getByRole('option', { name: `${firstDevice.name} · 每日用电`, exact: true })
        .click();
      const chart = trend.locator('svg.history-chart');
      if (await chart.count()) {
        await chart.focus();
        await chart.press('End');
        await page.getByRole('tooltip').waitFor();
        await trend.screenshot({ path: path.join(folder, '真实家庭-用电趋势与悬停详情.png') });
      }
    } else await page.keyboard.press('Escape');
    await page
      .locator('.energy-daily-panel')
      .screenshot({ path: path.join(folder, '真实家庭-每日用电.png') });
  }
  console.log(
    JSON.stringify({
      passed: true,
      sessionRestored: true,
      devices: snapshot.devices.length,
      metering,
      dailyPoints: points.length,
      cloudPoints: points.filter((point) => point.source === 'cloud').length,
      localPoints: points.filter((point) => point.source === 'local').length,
      errors: snapshot.notices.filter((notice) => notice.level === 'error').length,
    }),
  );
} finally {
  await application.close();
}
