import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { _electron } from 'playwright';
import { waitForSnapshot } from './snapshot-test-utils.mjs';

export async function testSettingsSave(options, testData, screenshots) {
  const parent = path.join(testData, 'settings-save');
  await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(path.join(parent, 'regression-'));
  const settingsFile = path.join(directory, 'settings.json');
  await writeFile(settingsFile, JSON.stringify({ trayShortcut: '' }));
  const launch = () =>
    _electron.launch({
      ...options,
      args: options.args.filter((arg) => !['--tray', '--start-minimized'].includes(arg)),
      env: { ...options.env, MIHOME_TEST_DATA_DIR: directory },
    });
  const errors = [];
  const navigate = (page, name) =>
    page
      .locator('.sidebar .nav-item')
      .filter({ hasText: new RegExp(`^${name}$`) })
      .click();
  const clean = (page) =>
    page
      .getByRole('region', { name: '未保存设置', exact: true })
      .waitFor({ state: 'hidden', timeout: 5000 });
  let app = await launch();
  try {
    const page = await app.firstWindow();
    page.on('pageerror', (error) => errors.push(error.message));
    await waitForSnapshot(page, (s) => s.mode === 'demo', 'settings save regression');
    await navigate(page, '设置');
    const traySpeaker = () => page.getByRole('combobox', { name: '托盘音乐控制音箱', exact: true });
    const chooseSpeaker = async () => {
      await traySpeaker().click();
      await page.getByRole('option', { name: '小爱音箱 · 客厅', exact: true }).click();
    };
    await chooseSpeaker();
    assert.deepEqual(JSON.parse(await readFile(settingsFile, 'utf8')).traySpeakerTargets ?? {}, {});
    await page.getByRole('button', { name: '取消修改', exact: true }).click();
    await clean(page);
    assert.match(await traySpeaker().innerText(), /自动选择在线音箱/);
    await chooseSpeaker();
    await page.getByLabel('耗材与电池提醒', { exact: true }).click();
    await page.getByLabel('查看摄像头后切回原家庭', { exact: true }).click();
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await clean(page);
    assert.equal(JSON.parse(await readFile(settingsFile, 'utf8')).maintenanceAlerts.enabled, false);
    assert.equal(JSON.parse(await readFile(settingsFile, 'utf8')).returnHomeAfterCamera, false);
    assert.deepEqual(JSON.parse(await readFile(settingsFile, 'utf8')).traySpeakerTargets, {
      '["demo","demo-home"]': 'demo-speaker',
    });
    await navigate(page, '首页');
    assert.equal(await page.getByText('设置尚未保存', { exact: true }).count(), 0);
    await navigate(page, '设置');
    assert.equal(
      await page.getByLabel('耗材与电池提醒', { exact: true }).getAttribute('aria-checked'),
      'false',
    );
    await page.getByLabel('低电量提醒阈值', { exact: true }).fill('15');
    await page.getByLabel('耗材剩余提醒阈值', { exact: true }).fill('12');
    await page.getByLabel('安防', { exact: true }).click();
    await page.getByLabel('自动刷新间隔', { exact: true }).fill('180');
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await clean(page);
    const saved = JSON.parse(await readFile(settingsFile, 'utf8'));
    assert.deepEqual(saved.maintenanceAlerts, { enabled: false, battery: 15, consumable: 12 });
    assert.deepEqual(saved.hiddenPages, ['security']);
    assert.equal(saved.refreshSeconds, 180);
    await navigate(page, '环境');
    assert.equal(await page.getByText('设置尚未保存', { exact: true }).count(), 0);
    await app.close();
    app = await launch();
    const reopened = await app.firstWindow();
    reopened.on('pageerror', (error) => errors.push(error.message));
    await waitForSnapshot(reopened, (s) => s.mode === 'demo', 'saved preferences after restart');
    await navigate(reopened, '设置');
    await clean(reopened);
    assert.match(
      await reopened.getByRole('combobox', { name: '托盘音乐控制音箱', exact: true }).innerText(),
      /小爱音箱 · 客厅/,
    );
    assert.equal(
      await reopened
        .getByLabel('查看摄像头后切回原家庭', { exact: true })
        .getAttribute('aria-checked'),
      'false',
    );
    assert.equal(
      await reopened.getByLabel('耗材与电池提醒', { exact: true }).getAttribute('aria-checked'),
      'false',
    );
    assert.equal(await reopened.getByLabel('低电量提醒阈值', { exact: true }).inputValue(), '15');
    assert.equal(await reopened.getByLabel('耗材剩余提醒阈值', { exact: true }).inputValue(), '12');
    assert.equal(await reopened.getByLabel('自动刷新间隔', { exact: true }).inputValue(), '180');
    assert.equal(
      await reopened
        .locator('.sidebar .nav-item')
        .filter({ hasText: /^安防$/ })
        .count(),
      0,
    );
    await reopened.getByLabel('低电量提醒阈值', { exact: true }).fill('0');
    await reopened.getByRole('button', { name: '保存设置', exact: true }).click();
    assert.equal(JSON.parse(await readFile(settingsFile, 'utf8')).maintenanceAlerts.battery, 15);
    assert.equal(await reopened.getByRole('region', { name: '未保存设置' }).count(), 1);
    await reopened.getByLabel('低电量提醒阈值', { exact: true }).fill('15');
    await clean(reopened);
    await reopened.locator('#maintenance-enabled').scrollIntoViewIfNeeded();
    await reopened.screenshot({ path: path.join(screenshots, '设置保存-重启验证.png') });
    assert.deepEqual(errors, []);
    console.log(
      JSON.stringify({
        settingsSave: true,
        persisted: true,
        restart: true,
        traySpeakerSaved: true,
        traySpeakerDraftCancel: true,
        invalidInputRetained: true,
      }),
    );
  } finally {
    await app.evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) window.destroy();
    });
    await app.close();
  }
}
