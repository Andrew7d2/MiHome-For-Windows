import { brandConfig } from './brand-config.cjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright';
import { waitForSnapshot } from './snapshot-test-utils.mjs';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
assert.ok(process.env.MIHOME_TEST_DATA_DIR, 'Use an isolated confirmed test profile');
const executable = process.argv.find((arg) => arg.startsWith('--executable='))?.slice(13);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const application = await _electron.launch({
  executablePath:
    executable ?? path.join(project, `${brandConfig().release}/win-unpacked/MiHome-Windows.exe`),
  args: process.env.MIHOME_REQUIRE_SPEAKER_STATE === '1' ? ['--tray'] : [],
  env,
  timeout: 30_000,
});
try {
  const page = await application.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await waitForSnapshot(page, (s) => s.mode === 'live' && Boolean(s.account), 'session restored');
  const snapshot = await page.evaluate(() => window.mihome.refresh());
  assert.equal(snapshot.mode, 'live');
  assert.ok(snapshot.devices.length > 0);
  const bedroomLamp = snapshot.devices.find((device) => device.name === '卧室灯');
  if (bedroomLamp) assert.equal(bedroomLamp.kind, 'light');
  let speakerStateConfirmed = false;
  if (process.env.MIHOME_REQUIRE_SPEAKER_STATE === '1') {
    const speaker = snapshot.devices.find((device) => device.kind === 'speaker');
    assert.ok(speaker);
    const fresh = await page.evaluate((did) => window.mihome.getDevice(did), speaker.did);
    const property = fresh.properties.find((p) => p.name === 'playing-state');
    assert.equal(property?.status, 'ok');
    const label = property.values.find((option) => option.value === property.value)?.description;
    const expected = /^(playing|播放中|播放)$/i.test(label ?? '')
      ? '暂停'
      : /^(pause|stop|paused|stopped)$/i.test(label ?? '')
        ? '播放'
        : null;
    assert.ok(expected);
    const tray = application.windows().find((window) => window.url().endsWith('/tray.html'));
    assert.ok(tray);
    await tray.waitForFunction(
      (expected) =>
        document.querySelector('.speaker-transport .transport-main')?.getAttribute('aria-label') ===
        expected,
      expected,
    );
    assert.equal(
      await tray.locator('main > section').first().getAttribute('class'),
      'panel tray-speakers',
    );
    assert.equal(await tray.locator('.voice-fab').count(), 1);
    speakerStateConfirmed = true;
  }
  const messages = await page.evaluate(() => window.mihome.messages());
  const minimumMessages = Number(process.env.MIHOME_MIN_CLOUD_MESSAGES ?? 0);
  assert.ok(Number.isSafeInteger(minimumMessages) && minimumMessages >= 0);
  assert.ok(messages.length >= minimumMessages, 'Expected cloud notifications must be present');
  assert.ok(messages.every((message) => message.homeId === snapshot.homeId));
  assert.ok(messages.every((message) => Number.isFinite(message.at) && message.title));
  assert.equal(messages.filter((message) => message.category === '同步提示').length, 0);
  const navigate = async (name) =>
    page
      .locator('.sidebar .nav-item')
      .filter({ hasText: new RegExp('^' + name) })
      .click();
  await page.getByRole('button', { name: '查看消息', exact: true }).click();
  await page
    .locator('.cloud-messages .history-loading')
    .waitFor({ state: 'hidden', timeout: 30_000 });
  assert.equal(await page.locator('.cloud-messages [role="alert"]').count(), 0);
  await page.waitForFunction(
    (count) => document.querySelectorAll('.cloud-messages .message-row').length === count,
    messages.length,
  );
  assert.equal(await page.locator('.cloud-messages .message-row').count(), messages.length);
  await navigate('环境');
  const dedicatedSensors = await page
    .locator('.environment-sensor-grid .environment-device-card')
    .count();
  const airText = await page.locator('.environment-air-grid').innerText();
  if (process.env.MIHOME_REQUIRE_PURIFIER_READINGS === '1') {
    assert.ok(airText.includes('PM2.5') && airText.includes('粉尘'));
    const purifier = page.locator('.environment-air-card').filter({ hasText: 'PM2.5' });
    assert.ok((await purifier.count()) > 0);
    assert.equal(
      await purifier.locator('.environment-reading').filter({ hasText: '暂不可读' }).count(),
      0,
    );
  }
  const temperatureSources = await page.locator('.environment-chart-legend button').count();
  await navigate('电量');
  await page.getByRole('combobox', { name: '用电趋势类型', exact: true }).click();
  await page.getByRole('option', { name: '用电趋势', exact: true }).click();
  await page.waitForFunction(
    () =>
      document.querySelector('.energy-metrics')?.getAttribute('aria-busy') === 'false' &&
      !document.querySelector('.history-panel .history-loading'),
  );
  if (process.env.MIHOME_REQUIRE_ENERGY_CURVE === '1')
    await page.waitForFunction(
      () => document.querySelectorAll('.history-panel svg circle').length > 0,
    );
  const energyCurvePoints = await page.locator('.history-panel svg circle').count();
  if (process.env.MIHOME_REQUIRE_ENERGY_CURVE === '1') assert.ok(energyCurvePoints > 0);
  assert.ok(!(await page.locator('.history-panel').innerText()).includes('NaN'));
  assert.equal(await page.locator('.login-modal').count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      passed: true,
      sessionRestored: true,
      homes: snapshot.homes.length,
      devices: snapshot.devices.length,
      cloudMessages: messages.length,
      deviceNotifications: messages.filter((message) => message.category === '设备通知').length,
      sceneExecutions: messages.filter((message) => message.category === '场景日志').length,
      allMessagesCurrentHome: true,
      dedicatedSensors,
      temperatureSources,
      energyCurvePoints,
      airHasCo2: airText.includes('CO₂'),
      airHasFormaldehyde: airText.includes('甲醛'),
      airHasPurifierPm25: airText.includes('PM2.5'),
      airHasPurifierDust: airText.includes('粉尘'),
      speakerStateConfirmed,
      rendererErrors: errors,
      deviceWrites: 0,
    }),
  );
} finally {
  await application.close();
}
