import assert from 'node:assert/strict';
import path from 'node:path';

export async function testWorkspaceFeatures(app, url, initial, screenshots) {
  const opening = app.waitForEvent('window');
  const id = await app.evaluate(async ({ BrowserWindow }) => {
    const window = new BrowserWindow({
      width: 1320,
      height: 920,
      show: true,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    await window.loadURL('about:blank');
    return window.id;
  });
  const page = await opening,
    errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.addInitScript((initial) => {
      const current = structuredClone(initial),
        listeners = new Set();
      current.settings.theme = 'light';
      current.settings.dashboardLayouts = { obsolete: true };
      current.settings.pageOrder = ['dashboard', 'home'];
      const fixture = (window.__workspace = {
        current,
        files: [],
        historyCalls: 0,
        energyCalls: 0,
        writes: [],
      });
      const emit = () => {
        listeners.forEach((fn) => fn(structuredClone(current)));
        return structuredClone(current);
      };
      const find = (did) => structuredClone(current.devices.find((d) => d.did === did));
      fixture.emit = emit;
      window.mihome = {
        bootstrap: async () => structuredClone(current),
        onSnapshot: (fn) => {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
        getDevice: async (did) => find(did),
        history: async () => {
          fixture.historyCalls++;
          return [];
        },
        energyHistory: async () => {
          fixture.energyCalls++;
          return [];
        },
        messages: async () => [],
        accounts: async () => [],
        saveSettings: async (settings) => {
          current.settings = settings;
          return emit();
        },
        dataFile: async (...args) => {
          fixture.files.push(args);
          return true;
        },
        exportDiagnostics: async (did) => {
          fixture.files.push(['diagnostic', did]);
          return true;
        },
        diagnostics: async (did) => ({
          model: find(did).model,
          communication: { route: 'LAN', respondedAt: Date.now() },
          properties: find(did).properties,
          actions: [],
        }),
        setProperty: async (request) => {
          fixture.writes.push(request);
          const d = current.devices.find((d) => d.did === request.did);
          const p = d.properties.find((p) => p.siid === request.siid && p.piid === request.piid);
          p.value = request.value;
          emit();
          return structuredClone(d);
        },
        setTrayExpanded: async () => {},
        showMain() {},
        close() {},
        minimize() {},
        refresh: async () => emit(),
        runScene: async () => {},
      };
    }, initial);
    await page.goto(url);
    const nav = (label) =>
      page
        .locator('.sidebar .nav-item')
        .filter({ hasText: new RegExp('^' + label + '$') })
        .click();
    await page.locator('.hero-card').waitFor();
    await page.keyboard.press('Control+k');
    await page.getByRole('dialog', { name: '快速命令' }).waitFor();
    await page.getByRole('textbox', { name: '搜索设备、房间、场景' }).fill('客厅主灯');
    assert.equal(await page.locator('.command-row').count(), 1);
    await page.locator('.command-row>button').first().click();
    await page.locator('.device-controls').waitFor();
    await page.getByText('高级诊断', { exact: true }).click();
    await page.getByRole('button', { name: '导出脱敏报告' }).click();
    assert.equal((await page.locator('.diagnostic-table tbody tr').count()) > 0, true);
    await page.getByRole('button', { name: '关闭详情', exact: true }).click();
    assert.equal(
      await page
        .locator('.sidebar .nav-item')
        .filter({ hasText: /^仪表盘$/ })
        .count(),
      0,
    );
    await nav('智能');
    await page.getByRole('heading', { name: '智能', exact: true, level: 2 }).waitFor();
    await page.keyboard.press('Control+k');
    assert.equal(
      await page
        .getByRole('dialog', { name: '快速命令' })
        .getByText('仪表盘', { exact: true })
        .count(),
      0,
    );
    await page.keyboard.press('Escape');
    for (const theme of ['light', 'dark']) {
      await page.evaluate((theme) => {
        window.__workspace.current.settings.theme = theme;
        window.__workspace.emit();
      }, theme);
      await page.waitForFunction(
        (theme) => document.documentElement.dataset.theme === theme,
        theme,
      );
      await page.waitForTimeout(350);
      if (theme === 'dark') {
        const backgrounds = await page
          .locator('.command-launcher')
          .evaluateAll((elements) => elements.map((el) => getComputedStyle(el).backgroundColor));
        assert.ok(
          backgrounds.every((color) => {
            const rgb = color
              .match(/[\d.]+/g)
              ?.slice(0, 3)
              .map(Number);
            return rgb && rgb.every((value) => value < 80);
          }),
          `Dark controls must stay neutral and dark: ${backgrounds}`,
        );
      }
      await page.screenshot({
        path: path.join(screenshots, `智能-${theme}.png`),
        fullPage: true,
      });
      await page.keyboard.press('Control+k');
      await page.getByRole('textbox', { name: '搜索设备、房间、场景' }).fill('客厅');
      await page.screenshot({ path: path.join(screenshots, `快速命令-${theme}.png`) });
      await page.keyboard.press('Escape');
    }
    await nav('电量');
    await page.getByRole('button', { name: '导出今日 CSV' }).click();
    await page.getByRole('button', { name: '导出本月 CSV' }).click();
    await nav('环境');
    await page.getByRole('button', { name: '导出近 30 天 CSV' }).click();
    await nav('设置');
    await page.getByRole('button', { name: '备份历史', exact: true }).click();
    await page.getByRole('button', { name: '恢复历史', exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.__workspace.files.map((args) => args[0])), [
      'diagnostic',
      'energy',
      'energy',
      'environment',
      'backup-history',
      'restore-history',
    ]);
    await page.getByLabel('低电量提醒阈值', { exact: true }).fill('15');
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await page.waitForFunction(
      () => window.__workspace.current.settings.maintenanceAlerts?.battery === 15,
    );
    await page.screenshot({ path: path.join(screenshots, '提醒与备份设置.png'), fullPage: true });
    await page.getByLabel('首页', { exact: true }).click();
    await page.getByLabel('环境', { exact: true }).click();
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await page.waitForFunction(
      () =>
        ![...document.querySelectorAll('.sidebar .nav-item')].some(
          (el) => el.textContent === '首页',
        ),
    );
    assert.equal(
      await page
        .locator('.sidebar .nav-item')
        .filter({ hasText: /^环境$/ })
        .count(),
      0,
    );
    assert.equal(
      await page
        .locator('.sidebar .nav-item')
        .filter({ hasText: /^设置$/ })
        .count(),
      1,
    );
    await page.getByRole('button', { name: '显示全部页面', exact: true }).click();
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await page
      .locator('.sidebar .nav-item')
      .filter({ hasText: /^首页$/ })
      .waitFor();
    await nav('智能');
    await app.evaluate(({ BrowserWindow }, id) => {
      const w = BrowserWindow.fromId(id);
      w.setSize(980, 800);
      w.webContents.setZoomFactor(1.25);
    }, id);
    await page.waitForTimeout(250);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth + 2,
    );
    assert.equal(overflow, false, 'Smart page must fit a small high-DPI window');
    await page.screenshot({ path: path.join(screenshots, '智能-125缩放.png') });
    assert.deepEqual(errors, []);
    console.log(
      JSON.stringify({
        workspaceFeatures: true,
        dashboardRemoved: true,
        palette: true,
        exports: true,
        diagnostics: true,
        thresholds: true,
        dpi125: true,
        rendererErrors: errors,
      }),
    );
  } finally {
    await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.destroy(), id);
  }
}
