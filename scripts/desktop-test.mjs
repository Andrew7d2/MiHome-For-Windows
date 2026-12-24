import { brandConfig } from './brand-config.cjs';
import { testWorkspaceFeatures } from './workspace-features-ui-test.mjs';
import { testSettingsSave } from './settings-save-ui-test.mjs';
import { testIteration216Ui } from './iteration-216-ui-test.mjs';
import { testShellWeatherUi } from './shell-weather-ui-test.mjs';
import { testIteration2161Ui } from './iteration-2161-ui-test.mjs';
import { testSyncRecoveryUi } from './sync-recovery-ui-test.mjs';
import { testMusicBridge } from './speaker-music-bridge-test.mjs';
import { testDeviceMetadataUi } from './device-metadata-ui-test.mjs';
import { testSpeakerMusicUi } from './speaker-music-ui-test.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { _electron } from 'playwright';
import { testUiRegressions } from './ui-regressions.mjs';
import { testModernUi } from './modern-ui-test.mjs';
import { testHeaderStickyUi } from './header-sticky-ui-test.mjs';
import { testEnvironmentUi } from './environment-ui-test.mjs';
import { testEnergyUi } from './energy-ui-test.mjs';
import { testControlsUi } from './controls-ui-test.mjs';
import { testDashboardUi } from './dashboard-ui-test.mjs';
import { testTrayControlsUi } from './tray-controls-ui-test.mjs';
import { testCompactDevicesUi } from './compact-devices-ui-test.mjs';
import { testTrayDrawerUi } from './tray-drawer-ui-test.mjs';
import { testWasherUi } from './washer-ui-test.mjs';
import { testSecurityUi } from './security-ui-test.mjs';
import { testTrayFavoritesUi } from './tray-favorites-ui-test.mjs';
import { waitForSnapshot } from './snapshot-test-utils.mjs';
import { testStartupVisibility } from './startup-visibility-test.mjs';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const manifest = JSON.parse(await readFile(path.join(project, 'package.json'), 'utf8'));
const version = manifest.releaseVersion;
const override = process.argv.find((arg) => arg.startsWith('--executable='))?.slice(13);
const packaged = process.argv.includes('--packaged') || Boolean(override);
const testData =
  process.env.MIHOME_TEST_DATA_DIR ?? path.join(os.tmpdir(), `mihome-windows-test-${Date.now()}`);
const screenshots = process.env.MIHOME_SCREENSHOTS_DIR ?? path.join(testData, 'screenshots');
await mkdir(testData, { recursive: true });
await mkdir(screenshots, { recursive: true });
const env = { ...process.env, MIHOME_TEST_DATA_DIR: testData, MIHOME_DEV_ROOT: project };
delete env.ELECTRON_RUN_AS_NODE;
const errors = [];
const options = {
  executablePath:
    override ??
    (packaged
      ? path.join(project, `${brandConfig().release}/win-unpacked/MiHome-Windows.exe`)
      : require('electron')),
  args: packaged
    ? ['--demo', '--tray']
    : [path.join(project, brandConfig().appRoot), '--demo', '--tray'],
  cwd: project,
  env,
  timeout: 30000,
};
let application = await _electron.launch(options);
try {
  const page = await application.firstWindow();
  const mainId = await (await application.browserWindow(page)).evaluate((window) => window.id);
  application.on('window', (window) =>
    window.on('pageerror', (error) => errors.push(error.message)),
  );
  page.on('pageerror', (error) => errors.push(error.message));
  const snapshot = () => page.evaluate(() => window.mihome.bootstrap());
  const navigate = async (name) => {
    if (name === '消息') {
      await page.getByRole('button', { name: '查看消息', exact: true }).click();
      await page.getByRole('complementary', { name: '消息中心', exact: true }).waitFor();
      return;
    }
    await page
      .locator('.sidebar .nav-item')
      .filter({ hasText: new RegExp('^' + name) })
      .first()
      .click();
  };
  const confirm = () => page.locator('.confirmation-modal .button.primary').click();
  const closeDrawer = async () => {
    const close = page.locator('.detail-drawer .drawer-header .icon-button').last();
    if (await close.count()) await close.click();
  };
  await page.waitForFunction(() => document.body.innerText.includes('客厅主灯'));
  assert.ok((await page.locator('body').innerText()).includes(version));
  assert.ok(!(await page.locator('body').innerText()).includes('Next'));
  assert.equal(await application.evaluate(({ app }) => app.getVersion()), manifest.version);
  assert.equal(
    await page.evaluate(async () => {
      await document.body.requestFullscreen();
      const active = document.fullscreenElement === document.body;
      await document.exitFullscreen();
      return active;
    }),
    true,
    'The owned application window can enter and exit fullscreen',
  );
  assert.deepEqual(
    await page.evaluate(async () => {
      const snapshot = await window.mihome.bootstrap();
      return window.mihome.deviceHistory(snapshot.devices[0].did, 1);
    }),
    { status: 'unavailable', records: [], partial: false },
    'Device history reaches the desktop service without inventing demo records',
  );
  await page.screenshot({ path: path.join(screenshots, `MiHome-Windows-${version}-首页.png`) });

  await navigate('设备');
  await page.getByPlaceholder('搜索设备名称、型号或房间').fill('客厅主灯');
  const before = await snapshot();
  await page
    .locator('.device-card')
    .filter({ hasText: '客厅主灯' })
    .locator('.device-card-main')
    .click();
  await page.waitForSelector('.property-editor-fields');
  assert.deepEqual(
    (await snapshot()).devices,
    before.devices,
    'Opening a device must not change it',
  );
  const brightness = page.getByRole('slider', { name: '亮度', exact: true });
  await brightness.fill('50');
  assert.equal(
    (await snapshot()).devices
      .find((d) => d.did === 'demo-light-1')
      .properties.find((p) => p.name === 'brightness').value,
    75,
  );
  await brightness.press('Tab');
  await waitForSnapshot(
    page,
    (state) =>
      state.devices
        .find((d) => d.did === 'demo-light-1')
        ?.properties.find((p) => p.name === 'brightness')?.value === 50,
    'slider release updated light brightness',
  );
  await page.screenshot({ path: path.join(screenshots, `MiHome-Windows-${version}-设备控制.png`) });
  await page
    .locator('.detail-drawer')
    .getByRole('button', { name: '调整顺序', exact: true })
    .click();
  await page.getByRole('button', { name: '上移 亮度', exact: true }).click();
  await waitForSnapshot(
    page,
    (state) => Object.values(state.settings.controlOrders).some((ids) => ids[0] === '2.2'),
    'saved control order',
  );
  await closeDrawer();

  await navigate('智能');
  await page.getByRole('button', { name: '执行场景 晚安', exact: true }).click();
  assert.equal(await page.locator('.confirmation-modal').count(), 0);
  await waitForSnapshot(
    page,
    (state) => {
      const lights = state.devices.filter((d) => d.kind === 'light');
      return (
        lights.length > 0 &&
        lights.every((d) => d.properties.find((p) => p.name === 'on')?.value === false)
      );
    },
    'night scene turned off the lights',
  );
  const beforeDemoReset = await snapshot();
  await page.evaluate(() => window.mihome.setDemo(true));
  await assert.rejects(
    page.evaluate(
      (scope) => window.mihome.runHomeAction('lights-off', undefined, scope),
      JSON.stringify([
        beforeDemoReset.mode,
        beforeDemoReset.account?.id,
        beforeDemoReset.homeId,
        beforeDemoReset.scopeGeneration,
      ]),
    ),
    /重新确认/,
  );
  await navigate('设备');
  await page.getByPlaceholder('搜索设备名称、型号或房间').fill('洗衣机');
  await page
    .locator('.device-card')
    .filter({ hasText: '洗衣机' })
    .locator('.device-card-main')
    .click();
  await page.waitForSelector('.washer-draft');
  const water = page
    .locator('.washer-draft')
    .getByRole('spinbutton', { name: '洗涤计划 水量', exact: true });
  await water.fill('7');
  assert.equal(
    (await snapshot()).devices
      .find((d) => d.did === 'demo-washer')
      .properties.find((p) => p.key === '2.11').value,
    5,
  );
  await page.locator('.washer-draft .button.primary').click();
  await confirm();
  await waitForSnapshot(
    page,
    (state) => {
      const device = state.devices.find((d) => d.did === 'demo-washer');
      return (
        device?.properties.find((p) => p.key === '2.11')?.value === 7 &&
        device?.properties.find((p) => p.name === 'status')?.value === 2
      );
    },
    'washer draft applied and started',
  );
  await closeDrawer();

  await navigate('设置');
  const settingsSearch = page.getByRole('searchbox', { name: '搜索设置' });
  await settingsSearch.fill('GitHub');
  await page.getByRole('button', { name: '启动时自动检查更新', exact: true }).click();
  await page.locator('#check-updates-on-start').waitFor();
  await settingsSearch.fill('');
  await navigate('设备');
  await page.getByPlaceholder('搜索设备名称、型号或房间').fill('');
  await page.getByRole('button', { name: '调整顺序', exact: true }).click();
  await page.getByRole('button', { name: '下移 客厅主灯', exact: true }).click();
  await waitForSnapshot(
    page,
    (state) => Object.values(state.settings.deviceOrders).some((ids) => ids[1] === 'demo-light-1'),
    'saved device order',
  );
  await page.getByRole('button', { name: '完成排序', exact: true }).click();
  await navigate('设置');
  assert.equal(await page.getByRole('button', { name: '体验演示', exact: true }).count(), 0);
  await page.locator('#price').fill('0.72');
  if ((await page.locator('#autostart').getAttribute('aria-checked')) !== 'true')
    await page.locator('#autostart').click();
  if ((await page.locator('#silent-start').getAttribute('aria-checked')) !== 'true')
    await page.locator('#silent-start').click();
  await page.getByRole('button', { name: '保存设置', exact: true }).click();
  await waitForSnapshot(
    page,
    (state) =>
      state.settings.electricityPrice === 0.72 &&
      state.settings.autoStart &&
      state.settings.silentStart,
    'saved electricity price and startup preferences',
  );
  const backupFile = path.join(testData, 'settings-backup.json');
  await application.evaluate(({ dialog }, file) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
  }, backupFile);
  await page.getByRole('button', { name: '导出备份', exact: true }).click();
  for (let i = 0; i < 20; i++) {
    try {
      await stat(backupFile);
      break;
    } catch {
      await page.waitForTimeout(50);
    }
  }
  const backup = await readFile(backupFile, 'utf8');
  assert.equal(JSON.parse(backup).settings.silentStart, true);
  const savedControlOrders = (await snapshot()).settings.controlOrders;
  const savedDeviceOrders = (await snapshot()).settings.deviceOrders;
  assert.ok(!/serviceToken|ssecurity|passToken/.test(backup));
  await page.locator('#price').fill('0.85');
  await page.locator('#silent-start').click();
  await page.getByRole('button', { name: '保存设置', exact: true }).click();
  await waitForSnapshot(
    page,
    (state) => state.settings.electricityPrice === 0.85 && !state.settings.silentStart,
    'changed electricity price',
  );
  await page.getByRole('button', { name: '导入备份', exact: true }).click();
  await confirm();
  await waitForSnapshot(
    page,
    (state) => state.settings.electricityPrice === 0.72 && state.settings.silentStart,
    'restored electricity price and silent startup preference',
  );

  for (let cycle = 0; cycle < 20; cycle++) {
    for (const name of [
      '首页',
      '房间',
      '设备',
      '扫地机',
      '智能',
      '环境',
      '电量',
      '耗材',
      '消息',
      '设置',
    ]) {
      await navigate(name);
      assert.ok(!(await page.locator('body').innerText()).includes('undefined'));
    }
    await page.evaluate(() => window.mihome.refresh());
  }
  await navigate('首页');
  await page.locator('.room-card-main').filter({ hasText: '客厅' }).first().click();
  await page.locator('.drawer-device-row').filter({ hasText: '客厅空调' }).click();
  await page.waitForFunction(() => {
    const main = document.querySelector('.main-shell').getBoundingClientRect();
    const drawer = document.querySelector('.detail-drawer').getBoundingClientRect();
    return main.right <= drawer.left + 1;
  });
  await page.locator('.toast').waitFor({ state: 'hidden' });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: path.join(screenshots, `MiHome-Windows-${version}-家庭控制.png`) });
  await application.evaluate(
    ({ BrowserWindow }, id) => BrowserWindow.fromId(id).setSize(1100, 780),
    mainId,
  );
  await page.waitForFunction(() => window.innerWidth <= 1100);
  await page.screenshot({ path: path.join(screenshots, `MiHome-Windows-${version}-紧凑窗口.png`) });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
    ),
  );
  const tray = application.windows().find((window) => window.url().endsWith('/tray.html'));
  assert.ok(tray, 'Tray must reuse one dedicated window');
  const trayId = await (await application.browserWindow(tray)).evaluate((window) => window.id);
  assert.ok(
    await application.evaluate(({ BrowserWindow }, id) => {
      const window = BrowserWindow.fromId(id);

      return window.getBounds().width <= 601 && window.getContentBounds().width <= 600;
    }, trayId),
    'Tray must use the compact desktop width',
  );
  await application.evaluate(({ BrowserWindow }, id) => {
    const window = BrowserWindow.fromId(id);
    window.show();
    window.focus();
  }, trayId);
  await tray.waitForSelector('.tray-mode');
  // An owned hidden window must catch up when shown, without receiving background patches.
  await (await application.browserWindow(tray)).evaluate((window) => window.hide());
  const originalTheme = (await snapshot()).settings.theme;
  const alternateTheme = originalTheme === 'dark' ? 'light' : 'dark';
  const oldRevision = await tray.evaluate(async () => {
    window.trayStateEvents = [];
    window.stopTrayStateEvents = window.mihome.onSnapshotUpdate((frame) =>
      window.trayStateEvents.push(frame.kind),
    );
    return (await window.mihome.readSnapshot()).revision;
  });
  await page.evaluate(async (theme) => {
    const { settings } = await window.mihome.bootstrap();
    await window.mihome.saveSettings({ ...settings, theme });
  }, alternateTheme);
  await page.waitForFunction(
    (theme) => document.documentElement.dataset.theme === theme,
    alternateTheme,
  );
  assert.deepEqual(await tray.evaluate(() => window.trayStateEvents), []);
  await (await application.browserWindow(tray)).evaluate((window) => window.showInactive());
  await tray.waitForFunction(
    (theme) => document.documentElement.dataset.theme === theme,
    alternateTheme,
  );
  assert.deepEqual(await tray.evaluate(() => window.trayStateEvents), ['full']);
  assert.ok(
    (await tray.evaluate(async () => (await window.mihome.readSnapshot()).revision)) > oldRevision,
  );
  await tray.evaluate(async (theme) => {
    window.stopTrayStateEvents();
    const { settings } = await window.mihome.bootstrap();
    await window.mihome.saveSettings({ ...settings, theme });
  }, originalTheme);
  const trayImage = await application.evaluate(async ({ BrowserWindow }, id) => {
    const image = await BrowserWindow.fromId(id).webContents.capturePage(undefined, {
      stayHidden: true,
    });
    return image.toPNG().toString('base64');
  }, trayId);
  await writeFile(
    path.join(screenshots, `MiHome-Windows-${version}-托盘.png`),
    Buffer.from(trayImage, 'base64'),
  );
  assert.ok(
    await tray.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
    ),
  );
  for (let i = 0; i < 20; i++) {
    await tray.evaluate(() => window.mihome.close());
    const state = await application.evaluate(
      ({ BrowserWindow }, id) => ({
        count: BrowserWindow.getAllWindows().length,
        visible: BrowserWindow.fromId(id).isVisible(),
      }),
      trayId,
    );
    assert.equal(state.count, 2);
    assert.equal(state.visible, false);
    await application.evaluate(({ BrowserWindow }, id) => {
      const window = BrowserWindow.fromId(id);
      window.show();
      window.focus();
    }, trayId);
  }
  const collapsedWidth = await tray.evaluate(() => innerWidth);
  await tray.locator('.tray-favorites .device-card-main').first().click();
  await tray.locator('.detail-drawer').waitFor();
  await tray.waitForFunction((width) => innerWidth > width + 200, collapsedWidth);
  await tray.waitForFunction(() => {
    const main = document.querySelector('.main-shell').getBoundingClientRect();
    const drawer = document.querySelector('.detail-drawer').getBoundingClientRect();
    return drawer.x >= main.right - 1;
  });
  const sideBySide = await tray.evaluate(() => {
    const main = document.querySelector('.main-shell').getBoundingClientRect();
    const drawer = document.querySelector('.detail-drawer').getBoundingClientRect();
    return drawer.x >= main.right - 1;
  });
  assert.equal(
    sideBySide,
    true,
    'The real tray window expands for a separate right-side detail panel',
  );
  await tray.getByRole('button', { name: '关闭详情', exact: true }).click();
  await tray.waitForFunction((width) => Math.abs(innerWidth - width) < 3, collapsedWidth);
  await tray.evaluate(() => window.mihome.showMain());
  assert.equal(
    await application.evaluate(
      ({ BrowserWindow }, id) => BrowserWindow.fromId(id).isVisible(),
      mainId,
    ),
    true,
  );
  await testIteration216Ui(application, page.url(), await snapshot(), screenshots);
  await testShellWeatherUi(application, page.url(), await snapshot(), screenshots);
  await testIteration2161Ui(application, page.url(), await snapshot(), screenshots);
  await testWorkspaceFeatures(application, page.url(), await snapshot(), screenshots);
  await testSyncRecoveryUi(application, page.url(), await snapshot(), screenshots);
  await testUiRegressions(application, page.url(), await snapshot());
  await testModernUi(application, page.url(), await snapshot(), screenshots);
  await testHeaderStickyUi(application, page.url(), await snapshot(), screenshots);
  await testControlsUi(application, page.url(), await snapshot(), screenshots);
  await testEnvironmentUi(application, page.url(), await snapshot(), screenshots);
  await testEnergyUi(application, page.url(), await snapshot(), screenshots);
  await testDashboardUi(application, page.url(), await snapshot(), screenshots);
  await testTrayControlsUi(application, page.url(), await snapshot(), screenshots);
  await testSpeakerMusicUi(application, page.url(), await snapshot(), screenshots);
  await testMusicBridge(application, tray, screenshots);
  await testCompactDevicesUi(application, page.url(), await snapshot(), screenshots);
  await testDeviceMetadataUi(application, page.url(), await snapshot(), screenshots);
  await testTrayDrawerUi(application, page.url(), await snapshot(), screenshots);
  await testWasherUi(application, page.url(), await snapshot(), screenshots);
  await testSecurityUi(application, page.url(), await snapshot(), screenshots);
  await testTrayFavoritesUi(application, page.url(), await snapshot(), screenshots);
  await navigate('消息');
  const allRead = page.getByRole('button', { name: '全部已读', exact: true });
  if (await allRead.isEnabled()) await allRead.click();
  await page.waitForFunction(() => !document.querySelector('.sidebar .nav-badge'));
  await tray.waitForFunction(() => !document.querySelector('.notification-button i'), undefined, {
    polling: 100,
    timeout: 5000,
  });
  assert.deepEqual(errors, [], 'Renderer errors must be fixed before release');
  await page.evaluate(() => window.mihome.close());
  assert.equal(
    await application.evaluate(
      ({ BrowserWindow }, id) => BrowserWindow.fromId(id).isVisible(),
      mainId,
    ),
    false,
  );
  await tray.evaluate(() => window.mihome.showMain());
  assert.equal(
    await application.evaluate(
      ({ BrowserWindow }, id) => BrowserWindow.fromId(id).isVisible(),
      mainId,
    ),
    true,
  );
  await application.close();
  application = await _electron.launch(options);
  const reopened = await application.firstWindow();
  reopened.on('pageerror', (error) => errors.push(error.message));
  await waitForSnapshot(
    reopened,
    (state) => state.settings.autoStart && state.settings.silentStart,
    'startup preferences after restart',
  );
  assert.equal(
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().every((window) => !window.isVisible()),
    ),
    true,
    'silent restart must leave the main window and tray panel hidden',
  );
  assert.equal(application.windows().length, 1, 'silent restart must not create the tray panel');
  await reopened.evaluate(() => window.mihome.showMain());
  await reopened.locator('.sidebar .nav-item').filter({ hasText: /^设置/ }).click();
  assert.deepEqual(
    (await reopened.evaluate(() => window.mihome.bootstrap())).settings.controlOrders,
    savedControlOrders,
  );
  assert.deepEqual(
    (await reopened.evaluate(() => window.mihome.bootstrap())).settings.deviceOrders,
    savedDeviceOrders,
  );
  assert.equal(await reopened.locator('#autostart').getAttribute('aria-checked'), 'true');
  assert.equal(await reopened.locator('#silent-start').getAttribute('aria-checked'), 'true');
  assert.deepEqual(errors, [], 'Restart must not introduce renderer errors');
  await application.close();
  application = null;
  await testStartupVisibility(options, testData);
  await testSettingsSave(options, testData, screenshots);
  console.log(
    JSON.stringify({
      passed: true,
      version,
      packaged,
      navigationCycles: 20,
      windowCycles: 20,
      functional: [
        'read-only open',
        'slider write',
        'scene',
        'washer draft',
        'settings',
        'backup/restore',
        'compact layout',
        'tray lifecycle',
        'unknown power reads without writing',
        'visible write failure without resubmitting',
        'device and control orders survive restart and backup restore',
        'QR failure leaves loading state',
        'startup preference survives restart',
        'silent startup persists, restores, suppresses all windows and opens from tray',
        'legacy settings and start-minimized launch visibility',
        'confirmed login closes QR before initial sync',
        'authenticated login without QR',
      ],
      rendererErrors: errors,
    }),
  );
} catch (error) {
  for (const [index, page] of (application?.windows() ?? []).entries()) {
    await page
      .screenshot({ path: path.join(screenshots, `失败-${index}.png`), timeout: 3000 })
      .catch(() => {});
    console.error(
      JSON.stringify(
        await page
          .evaluate(() => ({
            url: location.href,
            visible: !document.hidden,
            width: innerWidth,
            layout: ['.main-shell', '.detail-drawer'].map((selector) => ({
              selector,
              bounds: document.querySelector(selector)?.getBoundingClientRect().toJSON(),
            })),
          }))
          .catch(() => null),
      ),
    );
  }
  throw error;
} finally {
  await application?.close();
}
