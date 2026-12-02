import assert from 'node:assert/strict';
import path from 'node:path';

export async function testTrayFavoritesUi(application, rendererUrl, initial, screenshots) {
  const opened = application.waitForEvent('window');
  const id = await application.evaluate(async ({ BrowserWindow }) => {
    const window = new BrowserWindow({
      width: 600,
      height: 780,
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
    await page.addInitScript(
      (snapshot) => {
        const current = structuredClone(snapshot);
        current.mode = 'live';
        current.account = { id: 'tray-sort-account-a', name: '排序测试' };
        current.homeId = 'tray-sort-home-a';
        current.homes = ['tray-sort-home-a', 'tray-sort-home-b'].map((id) => ({
          id,
          name: id,
          rooms: [],
        }));
        current.scenes = [
          { id: 'tray-sort-a', name: '夜间场景' },
          { id: 'scene-b', name: '照明场景' },
        ];
        const lamp = (did, name, kind = 'light') => ({
          did,
          name,
          model: kind === 'plug' ? 'fixture.plug.test' : 'fixture.light.test',
          online: true,
          kind,
          roomName: '客厅',
          properties: [
            {
              key: '2.1',
              siid: 2,
              piid: 1,
              name: 'on',
              description: '开关',
              format: 'bool',
              access: ['read', 'write'],
              value: true,
              status: 'ok',
              updatedAt: Date.now(),
            },
          ],
          actions: [],
          specLoaded: true,
        });
        current.devices = [
          lamp('tray-sort-a', '排序灯 A'),
          lamp('tray-sort-b', '排序插座 B', 'plug'),
          lamp('tray-sort-c', '排序灯 C'),
          lamp('tray-sort-hidden', '暂未收藏的灯'),
        ];
        const scope = (home = current.homeId, account = current.account.id) =>
          JSON.stringify([account, JSON.stringify(['tray-favorites', home])]);
        const combinedScope = (home = current.homeId, account = current.account.id) =>
          JSON.stringify([account, JSON.stringify(['tray-shortcuts', home])]);
        const mainScope = JSON.stringify([current.account.id, current.homeId]);
        current.settings.favoriteIds = ['tray-sort-a', 'tray-sort-b', 'tray-sort-c'];
        current.settings.deviceOrders = {
          [mainScope]: ['tray-sort-c', 'tray-sort-b', 'tray-sort-a', 'tray-sort-hidden'],
          [scope()]: ['tray-sort-hidden', 'tray-sort-a', 'tray-sort-b', 'tray-sort-c'],
          [scope('tray-sort-home-b')]: ['tray-sort-c', 'tray-sort-a', 'tray-sort-b'],
          [scope('tray-sort-home-a', 'tray-sort-account-b')]: [
            'tray-sort-b',
            'tray-sort-c',
            'tray-sort-a',
          ],
        };
        current.settings.trayColumns = 2;
        current.settings.trayShortcutOrders = {
          [combinedScope()]: [
            'scene:temporarily-hidden',
            'device:tray-sort-hidden',
            'scene:tray-sort-a',
            'scene:scene-b',
            'device:tray-sort-a',
            'device:tray-sort-b',
            'device:tray-sort-c',
          ],
          [combinedScope('tray-sort-home-b')]: [
            'device:tray-sort-c',
            'scene:scene-b',
            'device:tray-sort-a',
            'device:tray-sort-b',
            'scene:tray-sort-a',
          ],
          [combinedScope('tray-sort-home-a', 'tray-sort-account-b')]: [
            'device:tray-sort-b',
            'scene:tray-sort-a',
            'device:tray-sort-c',
            'device:tray-sort-a',
            'scene:scene-b',
          ],
        };
        const stored = localStorage.getItem(snapshot.trayFavoritesStorageKey);
        if (stored) current.settings = JSON.parse(stored);
        const listeners = new Set();
        const emit = () => {
          listeners.forEach((listener) => listener(structuredClone(current)));
          return structuredClone(current);
        };
        const persist = () =>
          localStorage.setItem(snapshot.trayFavoritesStorageKey, JSON.stringify(current.settings));
        const state = (window.__trayFavorites = {
          writes: [],
          actions: [],
          scenes: [],
          saves: 0,
          scope: scope(),
          mainScope,
          switchScope: (homeId, account = 'tray-sort-account-a') => {
            current.homeId = homeId;
            current.account = { id: account, name: '排序测试' };
            emit();
          },
          addFavorite: (did) => {
            current.settings.favoriteIds.push(did);
            persist();
            emit();
          },
        });
        window.mihome = {
          bootstrap: async () => structuredClone(current),
          onSnapshot: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
          refresh: async () => emit(),
          history: async () => [],
          energyHistory: async () => [],
          messages: async () => [],
          securityCameras: async () => [],
          getDevice: async (did) =>
            structuredClone(current.devices.find((item) => item.did === did)),
          setProperty: async (request) => {
            state.writes.push(request);
            return structuredClone(current.devices.find((item) => item.did === request.did));
          },
          invokeAction: async (...args) => state.actions.push(args),
          runScene: async (id) => state.scenes.push(id),
          saveSettings: async (settings) => {
            current.settings = structuredClone(settings);
            state.saves++;
            persist();
            return emit();
          },
          minimize() {},
          close() {},
          showMain() {},
        };
      },
      { ...initial, trayFavoritesStorageKey: 'tray-favorites-' + Date.now() },
    );
    const url = new URL(rendererUrl);
    url.searchParams.set('tray', '1');
    await page.goto(url.href);
    const panel = page.locator('.tray-shortcuts');
    const waitKeys = async (expected) => {
      await page.waitForFunction(
        (values) =>
          JSON.stringify(
            [...document.querySelectorAll('.tray-shortcut-grid > [data-shortcut-key]')].map(
              (item) => item.dataset.shortcutKey,
            ),
          ) === JSON.stringify(values),
        expected,
      );
    };
    const first = ['device:tray-sort-a', 'device:tray-sort-b', 'device:tray-sort-c'];
    await waitKeys(first);
    const scenes = page.locator('.tray-scenes');
    assert.equal(await scenes.locator('.tray-scene-list button').count(), 2);
    assert.equal(await scenes.locator('.device-card').count(), 0);
    assert.equal(await panel.locator('.tray-scene-list button').count(), 0);
    assert.equal(await panel.getByRole('heading', { name: '常用设备', exact: true }).count(), 1);
    const originalOrders = await page.evaluate(async () => {
      const snapshot = await window.mihome.bootstrap();
      return {
        main: snapshot.settings.deviceOrders[window.__trayFavorites.mainScope],
        combined: snapshot.settings.trayShortcutOrders,
      };
    });
    const columnCount = () =>
      panel
        .locator('.tray-shortcut-grid')
        .evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' ').length);
    const capture = async (name) => {
      const close = page.getByRole('button', { name: '关闭提示', exact: true });
      if (await close.count()) await close.click();
      await page.waitForTimeout(180);
      await page.screenshot({ path: path.join(screenshots, name) });
    };
    assert.equal(await columnCount(), 2);
    await panel.getByRole('button', { name: '单列布局', exact: true }).click();
    assert.equal(await columnCount(), 1);
    await capture('托盘-常用设备单列.png');
    await page.reload();
    await waitKeys(first);
    assert.equal(await columnCount(), 1);
    await panel.getByRole('button', { name: '双列布局', exact: true }).click();
    assert.equal(await columnCount(), 2);
    await capture('托盘-场景设备独立分区.png');
    await panel.getByRole('button', { name: '自定义排序', exact: true }).click();
    assert.equal(await panel.locator('.reorder-device [inert]').count(), 3);
    const power = await panel.locator('.device-power-toggle').first().boundingBox();
    await page.mouse.click(power.x + power.width / 2, power.y + power.height / 2);
    assert.equal(await page.evaluate(() => window.__trayFavorites.writes.length), 0);
    assert.equal(await page.locator('.detail-drawer').count(), 0);
    await panel.getByRole('button', { name: '上移 排序插座 B', exact: true }).click();
    await waitKeys(['device:tray-sort-b', 'device:tray-sort-a', 'device:tray-sort-c']);
    const rows = panel.locator('.reorder-device'),
      transfer = await page.evaluateHandle(() => new DataTransfer());
    await rows.nth(2).dispatchEvent('dragstart', { dataTransfer: transfer });
    await rows.nth(0).dispatchEvent('dragover', { dataTransfer: transfer });
    await rows.nth(0).dispatchEvent('drop', { dataTransfer: transfer });
    await transfer.dispose();
    await waitKeys(['device:tray-sort-c', 'device:tray-sort-b', 'device:tray-sort-a']);
    const saved = await page.evaluate(
      async () =>
        (await window.mihome.bootstrap()).settings.deviceOrders[window.__trayFavorites.scope],
    );
    assert.deepEqual(saved, ['tray-sort-hidden', 'tray-sort-c', 'tray-sort-b', 'tray-sort-a']);
    await panel.getByRole('button', { name: '完成排序', exact: true }).click();
    await panel.getByRole('button', { name: '取消收藏 排序插座 B', exact: true }).click();
    await waitKeys(['device:tray-sort-c', 'device:tray-sort-a']);
    await panel.getByRole('button', { name: '自定义排序', exact: true }).click();
    await panel.getByRole('button', { name: '下移 排序灯 C', exact: true }).click();
    await waitKeys(['device:tray-sort-a', 'device:tray-sort-c']);
    await panel.getByRole('button', { name: '完成排序', exact: true }).click();
    await page.evaluate(() => window.__trayFavorites.addFavorite('tray-sort-b'));
    await waitKeys(first);
    await page.reload();
    await waitKeys(first);
    const finalOrders = await page.evaluate(async () => {
      const snapshot = await window.mihome.bootstrap();
      return {
        main: snapshot.settings.deviceOrders[window.__trayFavorites.mainScope],
        combined: snapshot.settings.trayShortcutOrders,
      };
    });
    assert.deepEqual(finalOrders, originalOrders);
    await panel.getByRole('button', { name: '自定义排序', exact: true }).click();
    await page.evaluate(() => window.__trayFavorites.switchScope('tray-sort-home-b'));
    await waitKeys(['device:tray-sort-c', 'device:tray-sort-a', 'device:tray-sort-b']);
    assert.equal(await panel.getByRole('button', { name: '自定义排序', exact: true }).count(), 1);
    await page.evaluate(() =>
      window.__trayFavorites.switchScope('tray-sort-home-a', 'tray-sort-account-b'),
    );
    await waitKeys(['device:tray-sort-b', 'device:tray-sort-c', 'device:tray-sort-a']);
    await application.evaluate(
      ({ BrowserWindow }, id) => BrowserWindow.fromId(id).setContentSize(320, 780),
      id,
    );
    await panel.getByRole('button', { name: '自定义排序', exact: true }).click();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert.ok(
      await panel
        .locator('.compact-device-name')
        .first()
        .evaluate((item) => item.clientWidth > 40),
    );
    await capture('托盘-常用设备窄窗口.png');
    assert.equal(await scenes.locator('.tray-scene-list button').count(), 2);
    assert.equal(await page.evaluate(() => window.__trayFavorites.writes.length), 0);
    assert.equal(await page.evaluate(() => window.__trayFavorites.actions.length), 0);
    assert.equal(await page.evaluate(() => window.__trayFavorites.scenes.length), 0);
    assert.deepEqual(errors, []);
    return {
      separateSceneAndDeviceSections: true,
      trayFavoritesOrder: true,
      persistentColumnChoice: true,
      arrowAndDrag: true,
      persistsAcrossReload: true,
      isolatedByAccountAndHome: true,
      hiddenDeviceOrderRetained: true,
      mainDeviceOrderUnchanged: true,
      sortingBlocksDeviceControls: true,
    };
  } finally {
    await application.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.destroy(), id);
  }
}
