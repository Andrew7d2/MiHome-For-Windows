import assert from 'node:assert/strict';
import path from 'node:path';

export async function testDeviceMetadataUi(application, rendererUrl, initial, screenshots) {
  const opened = application.waitForEvent('window');
  const id = await application.evaluate(async ({ BrowserWindow }) => {
    const window = new BrowserWindow({
      width: 1280,
      height: 900,
      show: true,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    await window.loadURL('about:blank');
    return window.id;
  });
  const page = await opened;
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const imageRequests = { good: 0, missing: 0, recovered: 0 };
  const iconBase = 'https://cdn.cnbj1.fds.api.mi-img.com/mihome-metadata-fixture/';
  await page.route(iconBase + '**', async (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop();
    if (name === 'missing.svg') {
      imageRequests.missing++;
      return route.fulfill({ status: 404, contentType: 'text/plain', body: 'fixture missing' });
    }
    imageRequests[name === 'recovered.svg' ? 'recovered' : 'good']++;
    return route.fulfill({
      status: 200,
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="48" viewBox="0 0 32 48"><rect x="4" y="2" width="24" height="44" rx="8" fill="#cbe9dc"/><circle cx="16" cy="23" r="8" fill="white"/><path d="M12 23h8M16 19v8" stroke="#348469" stroke-width="2"/></svg>',
    });
  });
  try {
    await page.addInitScript(
      ({ snapshot, iconBase }) => {
        const current = structuredClone(snapshot);
        current.mode = 'demo';
        current.notices = [];
        current.settings.zoom = 1;
        current.settings.trayColumns = 2;
        current.settings.traySceneIds = {};
        current.settings.trayShortcutOrders = {};
        const device = (did, name, kind, extra = {}) => ({
          did,
          name,
          kind,
          model: 'fixture.' + kind + '.metadata',
          online: true,
          homeId: current.homeId,
          roomName: '客厅',
          properties: [],
          actions: [],
          specLoaded: true,
          ...extra,
        });
        current.devices = [
          device('metadata-good', '真实图标插座', 'plug', { icon: iconBase + 'good.svg' }),
          device('metadata-missing', '图标失效灯', 'light', { icon: iconBase + 'missing.svg' }),
          device('metadata-unsupported', '无公开规格设备', 'other', {
            specLoaded: false,
            specIssue: 'unsupported',
          }),
          device('metadata-temporary', '规格网络失败设备', 'other', {
            specLoaded: false,
            specIssue: 'temporary',
          }),
          device('metadata-unsafe', '非公开图标设备', 'other', {
            icon: 'http://127.0.0.1:44211/private.png',
          }),
        ];
        current.settings.favoriteIds = current.devices.map((item) => item.did);
        current.scenes = [
          { id: 'metadata-home', homeId: current.homeId, name: '保留的回家场景' },
          { id: 'metadata-rest', homeId: current.homeId, name: '保留的休息场景' },
        ];
        delete current.scenesError;
        const listeners = new Set();
        const emit = () => {
          listeners.forEach((listener) => listener(structuredClone(current)));
          return structuredClone(current);
        };
        const state = (window.__deviceMetadata = {
          writes: [],
          actions: [],
          scenes: [],
          reads: 0,
          refreshes: 0,
          reemit: () => emit(),
          recoverIcon: () => {
            current.devices.find((item) => item.did === 'metadata-missing').icon =
              iconBase + 'recovered.svg';
            emit();
          },
        });
        window.mihome = {
          bootstrap: async () => structuredClone(current),
          onSnapshot: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
          refresh: async () => {
            state.refreshes++;
            current.scenesError = '场景刷新失败，已保留本家庭的2个手动场景，请稍后重试。';
            return emit();
          },
          history: async () => [],
          energyHistory: async () => [],
          messages: async () => [],
          securityCameras: async () => [],
          getDevice: async (did) => {
            state.reads++;
            return structuredClone(current.devices.find((item) => item.did === did));
          },
          setProperty: async (request) => state.writes.push(request),
          invokeAction: async (...args) => state.actions.push(args),
          runScene: async (sceneId) => state.scenes.push(sceneId),
          saveSettings: async (settings) => {
            current.settings = structuredClone(settings);
            return emit();
          },
          minimize() {},
          close() {},
          showMain() {},
        };
      },
      { snapshot: initial, iconBase },
    );
    const rootUrl = new URL(rendererUrl);
    rootUrl.searchParams.delete('tray');
    await page.goto(rootUrl.href);
    const navigate = (name) =>
      page
        .locator('.sidebar .nav-item')
        .filter({ hasText: new RegExp('^' + name) })
        .click();
    const card = (name) => page.locator('.device-card').filter({ hasText: name });
    const good = card('真实图标插座');
    const missing = card('图标失效灯');
    await good.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => {
      const image = document.querySelector('.favorites-panel .device-artwork');
      return image?.naturalWidth === 32;
    });
    assert.equal(
      await good.locator('img.device-artwork').getAttribute('referrerpolicy'),
      'no-referrer',
    );
    assert.equal(
      await good
        .locator('img.device-artwork')
        .evaluate((image) => getComputedStyle(image).objectFit),
      'contain',
    );
    await page.waitForFunction(
      () =>
        ![...document.querySelectorAll('.favorites-panel .device-card')]
          .find((item) => item.textContent.includes('图标失效灯'))
          ?.querySelector('img.device-artwork'),
    );
    assert.equal(await missing.locator('.device-symbol > svg').count(), 1);
    assert.equal(await card('非公开图标设备').locator('.device-symbol > img').count(), 0);
    const beforeRerender = imageRequests.missing;
    await page.evaluate(() => window.__deviceMetadata.reemit());
    await page.waitForTimeout(220);
    assert.equal(
      imageRequests.missing,
      beforeRerender,
      'Failed artwork does not start a retry loop after snapshot refresh',
    );
    await page.screenshot({ path: path.join(screenshots, '设备图标-首页图片与失败兜底.png') });
    await navigate('设备');
    await good.scrollIntoViewIfNeeded();
    await page.waitForFunction(
      () => document.querySelector('.devices-grid .device-artwork')?.naturalWidth === 32,
    );
    assert.equal(
      await good
        .locator('img.device-artwork')
        .evaluate((image) => getComputedStyle(image).objectFit),
      'contain',
    );
    await page.waitForFunction(
      () =>
        ![...document.querySelectorAll('.devices-grid .device-card')]
          .find((item) => item.textContent.includes('图标失效灯'))
          ?.querySelector('img.device-artwork'),
    );
    assert.equal(await missing.locator('.device-symbol > svg').count(), 1);
    await page.evaluate(() => window.__deviceMetadata.recoverIcon());
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('.devices-grid .device-card')]
          .find((item) => item.textContent.includes('图标失效灯'))
          ?.querySelector('img.device-artwork')?.naturalWidth === 32,
    );
    await page.screenshot({ path: path.join(screenshots, '设备图标-设备页原图与恢复.png') });
    const drawer = page.locator('.detail-drawer');
    for (const [name, message] of [
      ['无公开规格设备', '此型号暂无公开的设备功能规格，暂时无法在这里控制。'],
      ['规格网络失败设备', '设备功能暂时加载失败，请检查网络并稍后刷新。'],
    ]) {
      await card(name).locator('.device-card-main').click();
      await drawer.locator('.device-warning').filter({ hasText: message }).waitFor();
      assert.equal(await drawer.locator('.property-editor-fields').count(), 0);
      assert.equal(await drawer.locator('.device-warning').count(), 1);
      await drawer.evaluate(async (element) => {
        await Promise.all(element.getAnimations().map((animation) => animation.finished));
      });
      const bounds = await drawer.boundingBox();
      assert.ok(
        bounds.x > 0 && bounds.x + bounds.width >= (await page.evaluate(() => innerWidth)) - 18,
      );
      await page.screenshot({ path: path.join(screenshots, `设备规格-${name}提示.png`) });
      await drawer.getByRole('button', { name: '关闭详情', exact: true }).click();
    }
    await navigate('智能');
    assert.equal(await page.locator('.scene-card').count(), 2);
    await page.getByRole('button', { name: '刷新设备', exact: true }).click();
    await page
      .locator('.scene-sync-warning')
      .filter({ hasText: '已保留本家庭的2个手动场景' })
      .waitFor();
    assert.deepEqual(await page.locator('.scene-card h3').allTextContents(), [
      '保留的回家场景',
      '保留的休息场景',
    ]);
    await page.screenshot({ path: path.join(screenshots, '场景-刷新失败保留列表提示.png') });
    const trayUrl = new URL(rootUrl);
    trayUrl.searchParams.set('tray', '1');
    await application.evaluate(({ BrowserWindow }, id) => {
      BrowserWindow.fromId(id).setContentSize(600, 780);
    }, id);
    await page.goto(trayUrl.href);
    await page.locator('.tray-shortcuts').waitFor();
    await page.getByRole('button', { name: '刷新设备', exact: true }).click();
    await page
      .locator('.tray-scenes .scene-sync-warning')
      .filter({ hasText: '已保留本家庭的2个手动场景' })
      .waitFor();
    assert.equal(await page.locator('.tray-scene-list button').count(), 2);
    assert.equal(await page.locator('.tray-shortcuts .device-card').count(), 5);
    await page.screenshot({ path: path.join(screenshots, '托盘-图标与场景刷新提示.png') });
    assert.deepEqual(
      await page.evaluate(() => ({
        writes: window.__deviceMetadata.writes,
        actions: window.__deviceMetadata.actions,
        scenes: window.__deviceMetadata.scenes,
      })),
      { writes: [], actions: [], scenes: [] },
    );
    assert.ok(imageRequests.good > 0);
    assert.ok(imageRequests.missing > 0);
    assert.ok(imageRequests.recovered > 0);
    assert.deepEqual(errors, []);
    return {
      deviceArtworkMainAndCompact: true,
      imageFitContain: true,
      failedArtworkFallback: true,
      changedArtworkRecovers: true,
      noArtworkRetryLoop: true,
      distinctSpecErrors: true,
      retainedScenesWithWarning: true,
      traySceneWarning: true,
      noControlCommands: true,
    };
  } finally {
    await application.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.destroy(), id);
  }
}
