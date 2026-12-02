import assert from 'node:assert/strict';
import path from 'node:path';

export async function testIteration216Ui(application, rendererUrl, initial, screenshots) {
  const opened = application.waitForEvent('window');
  const id = await application.evaluate(async ({ BrowserWindow }) => {
    const window = new BrowserWindow({
      width: 1100,
      height: 800,
      show: true,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    await window.loadURL('about:blank');
    return window.id;
  });
  const page = await opened;
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.addInitScript((initial) => {
      const current = structuredClone(initial);
      current.mode = 'demo';
      current.scenes = Array.from({ length: 100 }, (_, index) => ({
        id: `scene-${index}`,
        name: `日常场景 ${String(index + 1).padStart(3, '0')}`,
        homeId: current.homeId,
      }));
      const listeners = new Set();
      const emit = () => {
        listeners.forEach((fn) => fn(structuredClone(current)));
        return structuredClone(current);
      };
      const fixture = (window.__iteration = {
        current,
        sceneWrites: [],
        saved: 0,
        switchCalls: [],
        removed: [],
        accounts: [
          { id: 'account-a', name: '家庭账号', lastUsed: Date.now() },
          { id: 'account-b', name: '另一个账号', lastUsed: Date.now() - 1_000 },
        ],
      });
      fixture.emit = emit;
      window.mihome = {
        bootstrap: async () => structuredClone(current),
        onSnapshot: (fn) => {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
        refresh: async () => emit(),
        saveSettings: async (settings) => {
          current.settings = settings;
          fixture.saved++;
          return emit();
        },
        history: async () => [],
        energyHistory: async () => [],
        messages: async () => [],
        getDevice: async (did) => structuredClone(current.devices.find((d) => d.did === did)),
        runScene: async (id) => {
          fixture.sceneWrites.push(id);
        },
        accounts: async () => structuredClone(fixture.accounts),
        switchAccount: async (id) => {
          fixture.switchCalls.push(id);
          current.mode = 'live';
          current.account = { id, name: fixture.accounts.find((a) => a.id === id).name };
          return emit();
        },
        forgetAccount: async (id) => {
          fixture.removed.push(id);
          fixture.accounts = fixture.accounts.filter((a) => a.id !== id);
          return emit();
        },
        backup: async () => false,
        restore: async () => null,
        minimize() {},
        close() {},
        showMain() {},
        setTrayExpanded: async () => {},
      };
    }, initial);
    const navigate = async (label) =>
      page
        .locator('.sidebar .nav-item')
        .filter({ hasText: new RegExp('^' + label + '$') })
        .click();
    const choose = async (label, option) => {
      await page.getByRole('combobox', { name: label, exact: true }).click();
      await page.getByRole('option', { name: option, exact: true }).click();
    };
    await page.goto(rendererUrl);
    await page.locator('.hero-bottom').waitFor();
    await application.evaluate(
      ({ BrowserWindow }, id) => BrowserWindow.fromId(id).webContents.setZoomFactor(1),
      id,
    );
    assert.equal(
      await page
        .locator('.sidebar .nav-item')
        .filter({ hasText: /^消息$/ })
        .count(),
      0,
    );
    assert.equal(await page.locator('.attention-panel').count(), 0);
    const heading = await page.locator('.topbar h1').innerText();
    await page.getByRole('button', { name: '查看消息', exact: true }).click();
    await page.locator('.messages-drawer').waitFor();
    assert.equal(await page.locator('.topbar h1').innerText(), heading);
    await page.keyboard.press('Escape');
    await page.locator('.messages-drawer').waitFor({ state: 'hidden' });
    await navigate('设置');
    await page.locator('#refresh').waitFor();
    await page.locator('#price').fill('0.82');
    await page.evaluate(() => {
      window.__iteration.current.settings.trayColumns = 1;
      window.__iteration.emit();
    });
    await page.locator('.settings-external').waitFor();
    assert.equal(await page.locator('#price').inputValue(), '0.82');
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await page.waitForFunction(() => window.__iteration.current.settings.electricityPrice === 0.82);
    assert.equal(await page.evaluate(() => window.__iteration.current.settings.trayColumns), 1);
    await page.locator('#price').fill('0.83');
    await page.evaluate(() => {
      window.__iteration.current.settings.electricityPrice = 0.84;
      window.__iteration.emit();
    });
    await page.locator('.settings-conflict').waitFor();
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    assert.equal(
      await page.evaluate(() => window.__iteration.current.settings.electricityPrice),
      0.84,
    );
    await page.locator('.settings-conflict input').check();
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await page.waitForFunction(() => window.__iteration.current.settings.electricityPrice === 0.83);
    const savedBeforeDraft = await page.evaluate(() => window.__iteration.saved);
    await page.locator('#refresh').fill('1800');
    await navigate('智能');
    await page.getByRole('heading', { name: '设置尚未保存', exact: true }).waitFor();
    await page
      .locator('.confirmation-modal')
      .getByRole('button', { name: '取消', exact: true })
      .click();
    assert.equal(await page.locator('#refresh').inputValue(), '1800');
    assert.equal(await page.evaluate(() => window.__iteration.saved), savedBeforeDraft);
    await navigate('智能');
    await page.locator('.confirmation-modal .button.primary').click();
    await page.locator('.scene-search').waitFor();
    assert.equal(await page.locator('.scene-card').count(), 100);
    const height = await page
      .locator('.scene-card')
      .first()
      .evaluate((node) => node.getBoundingClientRect().height);
    assert.ok(height <= 150, `Scene card must be compact: ${height}`);
    await page.getByRole('textbox', { name: '搜索场景', exact: true }).fill('050');
    assert.equal(await page.locator('.scene-card').count(), 1);
    const sceneToggle = page.getByRole('switch', {
      name: '日常场景 050在托盘快捷面板显示',
      exact: true,
    });
    await sceneToggle.click();
    assert.equal(await sceneToggle.getAttribute('aria-checked'), 'false');
    assert.equal(await page.evaluate(() => window.__iteration.sceneWrites.length), 0);
    await page.getByRole('textbox', { name: '搜索场景', exact: true }).fill('');
    await page.screenshot({ path: path.join(screenshots, '2.1.6.0-场景搜索与紧凑卡片.png') });
    await navigate('设置');
    assert.equal(await page.locator('#weather-city').count(), 0);
    await choose('界面主题', '深色');
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await page.waitForFunction(
      () =>
        Number(
          getComputedStyle(document.querySelector('.topbar')).backgroundColor.match(/\d+/)[0],
        ) < 80,
    );
    const toast = page.getByRole('button', { name: '关闭提示', exact: true });
    if (await toast.count()) await toast.click();
    await navigate('智能');
    await page.screenshot({ path: path.join(screenshots, '2.1.6.0-深色场景.png') });
    await page.getByRole('button', { name: '查看消息', exact: true }).click();
    await page.locator('.messages-drawer').waitFor();
    await page.locator('.messages-drawer').evaluate(async (node) => {
      await Promise.all(node.getAnimations().map((animation) => animation.finished));
    });
    await page.screenshot({ path: path.join(screenshots, '2.1.6.0-消息侧边菜单.png') });
    await page.getByRole('button', { name: '关闭消息', exact: true }).click();
    await navigate('扫地机');
    await page.locator('.vacuum-card').first().waitFor();
    assert.ok(await page.locator('.vacuum-summary').count());
    await page.locator('.sidebar .account-button').click();
    await page.getByRole('heading', { name: '已保存的账号', exact: true }).waitFor();
    await page
      .locator('.saved-account')
      .filter({ hasText: '另一个账号' })
      .getByRole('button', { name: '切换', exact: true })
      .click();
    await page.waitForFunction(() => window.__iteration.current.account.id === 'account-b');
    await page.getByRole('button', { name: '移除账号 account-a', exact: true }).click();
    await page.getByRole('button', { name: '确认移除', exact: true }).click();
    await page.waitForFunction(() => window.__iteration.removed.length === 1);
    assert.deepEqual(await page.evaluate(() => window.__iteration.switchCalls), ['account-b']);
    assert.equal(await page.locator('.saved-account').count(), 1);
    assert.deepEqual(errors, []);
    console.log(
      JSON.stringify({
        iteration216: true,
        messageDrawer: true,
        compactSceneSearch: 100,
        displayToggleReadOnly: true,
        unsavedSettingsGuard: true,
        darkTheme: true,
        vacuum: true,
        accountSwitchAndRemove: true,
      }),
    );
  } catch (error) {
    console.log(
      JSON.stringify({
        iteration216Failure: await page.locator('body').innerText(),
        errors,
        url: page.url(),
      }),
    );
    await page.screenshot({ path: path.join(screenshots, '2.1.6.0-失败诊断.png') });
    throw error;
  } finally {
    await application.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.destroy(), id);
  }
}
