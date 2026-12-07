import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { _electron } from 'playwright';
import { PNG } from 'pngjs';

const [baseline, candidate, output] = process.argv.slice(2);
assert.ok(
  baseline && candidate && output,
  'Usage: node scripts/visual-regression.mjs <baseline> <candidate> <output>',
);
await mkdir(output, { recursive: true });
const stages = [
  ['首页', '家庭概览', '.hero-card'],
  ['房间', '房间', '.room-card'],
  ['设备', '设备', '.device-card'],
  ['扫地机', '扫地机', '.page-content h2'],
  ['智能', '智能', '.page-content h2'],
  ['安防', '安防', '.page-content h2'],
  ['环境', '环境', '.page-content h2'],
  ['电量', '电量', '.page-content h2'],
  ['耗材', '耗材', '.page-content h2'],
  ['设置', '设置', '.settings-page'],
];

async function collect(executable, label) {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'mihome-visual-'));
  const screenshots = new Map();
  const env = { ...process.env, MIHOME_TEST_DATA_DIR: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  const desktop = await _electron.launch({
    executablePath: path.resolve(executable),
    args: ['--demo', '--tray'],
    env,
  });
  try {
    const main = await desktop.firstWindow();
    await main.getByRole('heading', { name: '家庭概览' }).waitFor();
    const tray =
      desktop.windows().find((page) => /tray\.html$|tray=1$/.test(page.url())) ??
      (await desktop.waitForEvent('window', {
        predicate: (page) => /tray\.html$|tray=1$/.test(page.url()),
      }));
    await tray.getByRole('heading', { name: '托盘快捷面板' }).waitFor({ state: 'attached' });
    const mainWindow = await desktop.browserWindow(main);
    const trayWindow = await desktop.browserWindow(tray);
    const shot = async (page, key) => {
      await page.evaluate(async () => {
        await document.fonts.ready;
        window.scrollTo(0, 0);
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      const masks = [
        '.app-version',
        '.sidebar .version',
        '.hero-sync',
        '.page-footer',
        '.weather-chip',
        '.speaker-progress',
        '.app-about-version',
        '.energy-data-meta',
      ].map((selector) => page.locator(selector));
      const bytes = await page.screenshot({
        animations: 'disabled',
        caret: 'hide',
        mask: masks,
        maskColor: '#8a8a8a',
        path: path.join(output, label + '-' + key + '.png'),
      });
      screenshots.set(key, PNG.sync.read(bytes));
    };
    const navigate = (page) =>
      main
        .locator('.sidebar .nav-item')
        .filter({ hasText: new RegExp('^' + page) })
        .first()
        .click();
    for (const [theme, width] of [
      ['light', 1220],
      ['dark', 1024],
    ]) {
      await mainWindow.evaluate((window, size) => {
        window.show();
        if (window.isMaximized()) window.unmaximize();
        window.setContentSize(size, 760);
      }, width);
      await main.evaluate(async (value) => {
        const previous = await window.mihome.bootstrap();
        await window.mihome.saveSettings({ ...previous.settings, theme: value });
      }, theme);
      await main.locator('html').waitFor();
      await main.waitForFunction((mode) => document.documentElement.dataset.theme === mode, theme);
      for (const [page, heading, selector] of stages) {
        await navigate(page);
        await main.getByRole('heading', { name: heading, level: 1, exact: true }).waitFor();
        await main.locator(selector).first().waitFor();
        await shot(main, theme + '-' + page);
      }
      await navigate('设备');
      await main.getByPlaceholder('搜索设备名称、型号或房间').fill('客厅主灯');
      await main
        .locator('.device-card')
        .filter({ hasText: '客厅主灯' })
        .locator('.device-card-main')
        .click();
      await main.locator('.detail-drawer .property-editor-fields').first().waitFor();
      await shot(main, theme + '-设备抽屉');
      await main.keyboard.press('Escape');
      await main.keyboard.press('Control+k');
      await main.getByRole('dialog', { name: '快速命令' }).waitFor();
      await main.getByRole('textbox', { name: '搜索设备、房间、场景' }).fill('客厅');
      await shot(main, theme + '-快速命令');
      await main.keyboard.press('Escape');
      await main.getByRole('button', { name: '查看消息', exact: true }).click();
      await main.getByRole('complementary', { name: '消息中心', exact: true }).waitFor();
      await shot(main, theme + '-消息抽屉');
      await main.keyboard.press('Escape');
      await trayWindow.evaluate((window) => {
        window.setContentSize(600, 560);
        window.showInactive();
      });
      await shot(tray, theme + '-托盘');
      await trayWindow.evaluate((window) => window.hide());
    }
  } finally {
    await desktop.close();
  }
  return screenshots;
}

const old = await collect(baseline, 'baseline');
const current = await collect(candidate, 'candidate');
const comparison = [];
for (const [key, left] of old) {
  const right = current.get(key);
  assert.ok(right);
  if (left.width !== right.width || left.height !== right.height) {
    comparison.push({ key, old: [left.width, left.height], current: [right.width, right.height] });
    continue;
  }
  let different = 0;
  for (let i = 0; i < left.data.length; i += 4) {
    if (
      Math.max(
        Math.abs(left.data[i] - right.data[i]),
        Math.abs(left.data[i + 1] - right.data[i + 1]),
        Math.abs(left.data[i + 2] - right.data[i + 2]),
      ) > 12
    )
      different++;
  }
  comparison.push({
    key,
    changedPercent: +((100 * different) / (left.width * left.height)).toFixed(3),
  });
}
console.log(JSON.stringify({ pairs: comparison.length, comparison }));
