import assert from 'node:assert/strict';
import path from 'node:path';

export async function testSyncRecoveryUi(app, url, initial, screenshots) {
  const opened = app.waitForEvent('window');
  const id = await app.evaluate(async ({ BrowserWindow }) => {
    const w = new BrowserWindow({
      width: 1160,
      height: 850,
      show: true,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    await w.loadURL('about:blank');
    return w.id;
  });
  const page = await opened,
    errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.addInitScript((initial) => {
      const current = structuredClone(initial),
        listeners = new Set();
      current.mode = 'live';
      current.syncStatus = 'failed';
      current.syncError = '家庭同步失败，已保留上次的家庭和设备，请稍后刷新重试。';
      current.settings.theme = 'light';
      const emit = () => {
        listeners.forEach((fn) => fn(structuredClone(current)));
        return structuredClone(current);
      };
      const fixture = (window.__sync = { current, refreshes: 0, logins: 0, emit });
      window.mihome = {
        bootstrap: async () => structuredClone(current),
        onSnapshot: (fn) => {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
        refresh: async () => {
          fixture.refreshes++;
          current.syncStatus = 'syncing';
          current.syncError = undefined;
          emit();
          await new Promise((resolve) => {
            fixture.finish = resolve;
          });
          current.syncStatus = 'ready';
          return emit();
        },
        loginStart: async () => {
          fixture.logins++;
          current.mode = 'disconnected';
          current.account = undefined;
          current.homes = [];
          current.homeId = '';
          current.devices = [];
          current.scenes = [];
          emit();
          return {
            id: 'fixture-qr',
            url: 'https://account.xiaomi.com/fixture',
            image:
              'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>',
            expiresAt: Date.now() + 60000,
          };
        },
        loginPoll: async () => ({ status: 'waiting' }),
        history: async () => [],
        energyHistory: async () => [],
        messages: async () => [],
        accounts: async () => [],
        getDevice: async (did) => structuredClone(current.devices.find((d) => d.did === did)),
        setTrayExpanded: async () => {},
        minimize() {},
        close() {},
        showMain() {},
      };
    }, initial);
    const navigate = async (tray = false) => {
      const target = new URL(url);
      if (tray) target.searchParams.set('tray', '1');
      await page.goto(target.toString());
      await page.locator('.sync-banner').waitFor();
    };
    for (const tray of [false, true]) {
      await app.evaluate(
        ({ BrowserWindow }, { id, tray }) =>
          BrowserWindow.fromId(id).setSize(tray ? 440 : 1160, 850),
        { id, tray },
      );
      await navigate(tray);
      assert.match(await page.locator('.sync-banner').innerText(), /已保留/);
      if (!tray)
        assert.match(await page.locator('.sidebar .connection-pill').innerText(), /同步失败/);
      const old = await page.evaluate(() => ({
        homeId: __sync.current.homeId,
        dids: __sync.current.devices.map((d) => d.did),
      }));
      await page.getByRole('button', { name: '重新同步', exact: true }).click();
      await page.waitForFunction(
        () => __sync.refreshes === 1 && __sync.current.syncStatus === 'syncing',
      );
      assert.equal(await page.locator('.sync-banner').count(), 0);
      if (!tray)
        assert.match(await page.locator('.sidebar .connection-pill').innerText(), /正在同步/);
      await page.evaluate(() => __sync.finish());
      await page.waitForFunction(() => __sync.current.syncStatus === 'ready');
      assert.deepEqual(
        await page.evaluate(() => ({
          homeId: __sync.current.homeId,
          dids: __sync.current.devices.map((d) => d.did),
        })),
        old,
      );
      await page.evaluate(() => {
        __sync.current.syncStatus = 'auth-required';
        __sync.current.syncError = '登录验证已失效，自动续期未成功，请重新扫码登录。';
        __sync.current.settings.theme = 'dark';
        __sync.emit();
      });
      await page.getByRole('button', { name: '重新登录', exact: true }).waitFor();
      await page.getByRole('button', { name: '重新登录', exact: true }).hover();
      await page.evaluate(async () => {
        await Promise.allSettled(
          document
            .getAnimations()
            .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
            .map((animation) => animation.finished),
        );
      });
      assert.equal(
        await page
          .locator('.sync-banner .button')
          .evaluate((button) => getComputedStyle(button).backgroundColor),
        'rgb(53, 53, 53)',
      );
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
        ),
      );
      await page.screenshot({
        path: path.join(screenshots, `2.1.6.2-${tray ? '托盘' : '主窗口'}同步状态.png`),
      });
      await page.getByRole('button', { name: '重新登录', exact: true }).click();
      await page.getByAltText('米家登录二维码').waitFor();
      assert.equal(await page.evaluate(() => __sync.logins), 1);
    }
    assert.deepEqual(errors, []);
  } finally {
    await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.destroy(), id);
  }
}
