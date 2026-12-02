import assert from 'node:assert/strict';

export async function testUiRegressions(application, rendererUrl, demoSnapshot) {
  const opened = application.waitForEvent('window');
  const windowId = await application.evaluate(async ({ BrowserWindow }) => {
    const window = new BrowserWindow({
      width: 1100,
      height: 780,
      show: true,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    await window.loadURL('about:blank');
    return window.id;
  });
  const page = await opened;
  try {
    await page.addInitScript((initial) => {
      let current = structuredClone(initial);
      const listeners = new Set();
      const light = current.devices.find((device) => device.did === 'demo-light-1');
      const power = light.properties.find((property) => property.name === 'on');
      power.value = undefined;
      power.status = 'unavailable';
      const state = (window.__uiRegression = {
        reads: 0,
        writes: 0,
        lastValue: null,
        loginStarts: 0,
        loginPolls: 0,
        loginMode: 'failure',
        syncPending: false,
        finishSync: null,
        completeSync() {
          state.syncPending = false;
          state.finishSync?.();
          state.finishSync = null;
        },
        revealPower() {
          power.value = 1;
          power.status = 'ok';
          listeners.forEach((listener) => listener(structuredClone(current)));
        },
      });
      const emit = () => {
        listeners.forEach((listener) => listener(structuredClone(current)));
        return structuredClone(current);
      };
      const authenticate = () => {
        current = {
          ...current,
          mode: 'live',
          account: { id: 'fixture-login-user', name: '小米账号' },
          notices: [
            {
              id: 'fixture-sync-warning',
              at: Date.now(),
              level: 'warning',
              title: '账号已连接，家庭同步失败',
              body: '登录已保存。请点击刷新重试，无需重新扫码。',
            },
          ],
        };
        return emit();
      };
      window.mihome = {
        bootstrap: async () => structuredClone(current),
        onSnapshot: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        getDevice: async (did) => {
          state.reads++;
          return structuredClone(current.devices.find((device) => device.did === did));
        },
        setProperty: async (request) => {
          state.writes++;
          state.lastValue = request.value;
          throw new Error('设置已提交，但设备尚未回读确认，请稍后刷新核对。');
        },
        setDemo: async (enabled) => {
          if (!enabled)
            current = {
              ...current,
              mode: 'disconnected',
              account: null,
              devices: [],
              homes: [],
              scenes: [],
              homeId: '',
            };
          return emit();
        },
        loginStart: async () => {
          state.loginStarts++;
          if (state.loginMode === 'failure') throw new Error('测试：二维码服务暂不可用');
          if (state.loginMode === 'fast') return { status: 'success', snapshot: authenticate() };
          return {
            id: 'fixture-qr',
            url: 'https://account.xiaomi.com/fixture',
            image:
              'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="128" height="128"/%3E',
            expiresAt: Date.now() + 60_000,
          };
        },
        loginPoll: async () => {
          state.loginPolls++;
          authenticate();
          state.syncPending = true;
          await new Promise((resolve) => {
            state.finishSync = resolve;
          });
          return { status: 'success', snapshot: structuredClone(current) };
        },
        refresh: async () => emit(),
        history: async () => [],
        minimize() {},
        close() {},
        showMain() {},
      };
    }, demoSnapshot);
    await page.goto(rendererUrl);
    await page.waitForSelector('.favorite-grid .device-card');
    const light = page.locator('.device-card').filter({ hasText: '客厅主灯' }).first();
    assert.equal(await light.getByRole('switch').isDisabled(), true);
    await light.locator('.device-card-main').click();
    await page.waitForSelector('.detail-drawer .property-editor-fields');
    assert.equal(await page.evaluate(() => window.__uiRegression.reads), 1);
    assert.equal(await page.evaluate(() => window.__uiRegression.writes), 0);
    assert.equal(await page.locator('.confirmation-modal').count(), 0);

    await page.locator('.detail-drawer .drawer-header .icon-button').click();
    await page.evaluate(() => window.__uiRegression.revealPower());
    await light.getByRole('switch').click();
    const failure = page.locator('.error-banner [role="alert"], .error-banner[role="alert"]');
    await failure.waitFor();
    assert.match(await failure.innerText(), /设置已提交，但设备尚未回读确认/);
    assert.match(await failure.innerText(), /刷新核对/);
    assert.equal(await page.evaluate(() => typeof window.__uiRegression.lastValue), 'boolean');
    assert.equal(await page.evaluate(() => window.__uiRegression.lastValue), false);
    assert.equal(await page.locator('.confirmation-modal').count(), 0);
    assert.equal(await page.evaluate(() => window.__uiRegression.writes), 1);
    await page.getByRole('button', { name: '关闭错误提示', exact: true }).click();

    await page.getByRole('button', { name: '连接真实家庭', exact: true }).click();
    await page.waitForFunction(
      () => document.querySelector('.login-status')?.textContent === '二维码获取失败，请重试',
    );
    assert.match(
      await page.locator('.login-modal .inline-error').innerText(),
      /二维码服务暂不可用/,
    );
    assert.equal(await page.locator('.login-modal .loader').count(), 0);
    assert.equal(await page.getByAltText('米家登录二维码').count(), 0);
    assert.equal(await page.evaluate(() => window.__uiRegression.loginStarts), 1);
    assert.ok((await page.locator('.login-modal').innerText()).includes('当前服务器：中国大陆'));
    assert.ok(!(await page.locator('.login-modal').innerText()).includes('可在设置中切换'));

    await page.evaluate(() => {
      window.__uiRegression.loginMode = 'qr';
    });
    await page
      .locator('.login-modal')
      .getByRole('button', { name: '刷新二维码', exact: true })
      .click();
    await page.getByAltText('米家登录二维码').waitFor();
    await page.locator('.login-modal').waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => window.__uiRegression.loginPolls), 1);
    assert.equal(
      await page.evaluate(() => window.__uiRegression.syncPending),
      true,
      'QR must close before slow initial sync completes',
    );
    assert.equal(await page.evaluate(async () => (await window.mihome.bootstrap()).mode), 'live');
    await page.getByRole('button', { name: '查看消息', exact: true }).click();
    await page
      .locator('.messages-drawer .message-row')
      .filter({ hasText: '账号已连接，家庭同步失败' })
      .waitFor();
    await page.getByRole('button', { name: '关闭消息', exact: true }).click();
    assert.equal(await page.locator('.error-banner').count(), 0);
    await page.evaluate(() => window.__uiRegression.completeSync());

    await page.evaluate(() => {
      window.__uiRegression.loginMode = 'fast';
    });
    await page.locator('.sidebar .account-button').click();
    await page.getByRole('button', { name: '添加或重新连接账号', exact: true }).click();
    await page.waitForFunction(() => window.__uiRegression.loginStarts === 3);
    await page.locator('.login-modal').waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(async () => (await window.mihome.bootstrap()).mode), 'live');
    assert.equal(
      await page.evaluate(() => window.__uiRegression.loginPolls),
      1,
      'Fast login must not create a polling attempt',
    );
    assert.equal(await page.locator('.error-banner').count(), 0);
  } finally {
    await application.evaluate(
      ({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.destroy(),
      windowId,
    );
  }
}
