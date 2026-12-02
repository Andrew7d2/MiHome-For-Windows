import assert from 'node:assert/strict';
import path from 'node:path';

export async function testHeaderStickyUi(application, rendererUrl, initial, screenshots) {
  const opened = application.waitForEvent('window');
  const id = await application.evaluate(async ({ BrowserWindow }) => {
    const window = new BrowserWindow({
      width: 1280,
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
    await page.addInitScript((snapshot) => {
      const current = structuredClone(snapshot);
      current.mode = 'demo';
      const property = (piid, name, value, unit, format = 'float') => ({
        key: `2.${piid}`,
        siid: 2,
        piid,
        name,
        description: name,
        format,
        access: ['read'],
        status: 'ok',
        updatedAt: Date.now(),
        value,
        unit,
      });
      current.devices = Array.from({ length: 12 }, (_, index) => ({
        did: `header-meter-${index}`,
        name: `顶栏测试插座 ${index + 1}`,
        model: 'fixture.plug.header',
        roomName: '客厅',
        kind: 'plug',
        online: true,
        specLoaded: true,
        properties: [property(1, 'electric-power', 40 + index, 'watt')],
        actions: [
          {
            siid: 2,
            aiid: 1,
            name: 'restart-device',
            description: '重启设备',
            in: [],
            out: [],
          },
        ],
      }));
      current.settings.favoriteIds = current.devices.map((device) => device.did);
      current.scenes = [];
      const listeners = new Set();
      const emit = () => {
        listeners.forEach((listener) => listener(structuredClone(current)));
        return structuredClone(current);
      };
      const state = (window.__headerSticky = { refreshes: 0, minimized: 0, closed: 0, writes: 0 });
      window.mihome = {
        bootstrap: async () => structuredClone(current),
        onSnapshot: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        refresh: async () => {
          state.refreshes++;
          return emit();
        },
        history: async () => [],
        energyHistory: async () => [],
        messages: async () => [],
        securityCameras: async () => [],
        getDevice: async (did) =>
          structuredClone(current.devices.find((device) => device.did === did)),
        invokeAction: async () => {
          state.writes++;
          throw new Error('No real operation expected');
        },
        saveSettings: async (settings) => {
          current.settings = settings;
          return emit();
        },
        minimize: () => {
          state.minimized++;
        },
        close: () => {
          state.closed++;
        },
        showMain() {},
      };
    }, initial);
    const url = new URL(rendererUrl);
    url.searchParams.delete('tray');
    await page.goto(url.href);
    const header = page.locator('.topbar');
    const energy = () =>
      page
        .locator('.sidebar .nav-item')
        .filter({ hasText: /^电量$/ })
        .click();
    await energy();
    await page.locator('.energy-device').first().waitFor();
    const assertSticks = async () => {
      await page.evaluate(() => window.scrollTo(0, 0));
      const before = await header.boundingBox();
      await page.evaluate(() => window.scrollTo(0, 1100));
      await page.waitForFunction(() => window.scrollY > 300);
      const after = await header.boundingBox();
      assert.ok(
        Math.abs(after.y - before.y) < 1,
        'The complete header stays at the same screen top',
      );
      assert.ok(Math.abs(after.y) < 1);
      assert.ok(
        await header.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          return (
            document.elementFromPoint(rect.x + 20, rect.y + 20)?.closest('.topbar') === element
          );
        }),
        'Scrolled content cannot paint over the header',
      );
      assert.notEqual(
        await header.evaluate((element) => getComputedStyle(element).backgroundColor),
        'rgba(0, 0, 0, 0)',
      );
    };
    await assertSticks();
    await page.getByRole('button', { name: '刷新设备', exact: true }).click();
    assert.equal(await page.evaluate(() => window.__headerSticky.refreshes), 1);
    await page.getByRole('button', { name: '最小化窗口', exact: true }).click();
    await page.getByRole('button', { name: '关闭窗口', exact: true }).click();
    assert.deepEqual(
      await page.evaluate(() => [window.__headerSticky.minimized, window.__headerSticky.closed]),
      [1, 1],
    );
    await page.screenshot({ path: path.join(screenshots, '顶栏-电量滚动后固定.png') });
    await page.getByRole('button', { name: '查看消息', exact: true }).click();
    await page.locator('.messages-drawer').waitFor();
    assert.match(await page.locator('.topbar h1').innerText(), /电量/);
    await page.getByRole('button', { name: '关闭消息', exact: true }).click();
    await energy();
    await page.locator('.environment-pill').click();
    await page
      .locator('.topbar h1')
      .filter({ hasText: /^设置$/ })
      .waitFor();
    await energy();

    await application.evaluate(
      ({ BrowserWindow }, id) => BrowserWindow.fromId(id).setContentSize(600, 780),
      id,
    );
    for (const zoom of [1, 0.8, 1.25]) {
      await application.evaluate(
        ({ BrowserWindow }, value) => {
          BrowserWindow.fromId(value.id).webContents.setZoomFactor(value.zoom);
        },
        { id, zoom },
      );
      await assertSticks();
      await page.getByRole('button', { name: '刷新设备', exact: true }).click();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    }
    await application.evaluate(
      ({ BrowserWindow }, id) => BrowserWindow.fromId(id).webContents.setZoomFactor(1),
      id,
    );
    await page.locator('.energy-device-heading').first().click();
    const drawer = page.locator('.detail-drawer');
    await drawer.getByRole('button', { name: '关闭详情', exact: true }).waitFor();
    await drawer.evaluate(async (element) => {
      await Promise.all(element.getAnimations().map((animation) => animation.finished));
    });
    const layers = await page.evaluate(() => ({
      header: Number(getComputedStyle(document.querySelector('.topbar')).zIndex),
      drawer: Number(getComputedStyle(document.querySelector('.detail-drawer')).zIndex),
    }));
    assert.ok(layers.header > layers.drawer);
    assert.ok(
      (await drawer.boundingBox()).y >= (await header.boundingBox()).height - 1,
      'The right drawer starts below the full-width header',
    );
    assert.ok(
      await drawer.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return !!document
          .elementFromPoint(rect.right - 22, rect.top + 22)
          ?.closest('.detail-drawer');
      }),
      'The drawer is clickable above the pinned header in a compact window',
    );
    await page.screenshot({ path: path.join(screenshots, '顶栏-600宽度详情覆盖.png') });
    await drawer.locator('.other-functions > summary').click();
    await drawer.getByRole('button', { name: '执行操作', exact: true }).click();
    await page.getByRole('dialog').waitFor();
    assert.ok(
      await page.evaluate(() => {
        const header = document.querySelector('.topbar');
        const rect = header.getBoundingClientRect();
        return !!document.elementFromPoint(rect.x + 20, rect.y + 20)?.closest('.modal-backdrop');
      }),
      'The confirmation backdrop covers the pinned header',
    );
    await page.screenshot({ path: path.join(screenshots, '顶栏-确认框覆盖.png') });
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await page.getByRole('button', { name: '关闭详情', exact: true }).click();
    assert.equal(await page.evaluate(() => window.__headerSticky.writes), 0);

    url.searchParams.set('tray', '1');
    await page.goto(url.href);
    await page.locator('.tray-favorites').waitFor();
    const trayBefore = await header.boundingBox();
    await page.locator('.page-content').evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    const trayAfter = await header.boundingBox();
    assert.ok(Math.abs(trayBefore.y - trayAfter.y) < 1);
    assert.equal(await header.evaluate((element) => getComputedStyle(element).zIndex), '12');
    assert.deepEqual(errors, []);
    return {
      stickyMainHeader: true,
      opaqueBackground: true,
      headerButtonsWork: true,
      compactZoom: true,
      drawerAndConfirmationAbove: true,
      trayUnchanged: true,
    };
  } finally {
    await application.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.destroy(), id);
  }
}
