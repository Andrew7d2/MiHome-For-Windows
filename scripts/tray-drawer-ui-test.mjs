import assert from 'node:assert/strict';
import path from 'node:path';

export async function testTrayDrawerUi(application, rendererUrl, initial, screenshots) {
  const opened = application.waitForEvent('window');
  const id = await application.evaluate(async ({ BrowserWindow }) => {
    const window = new BrowserWindow({
      width: 600,
      height: 710,
      useContentSize: true,
      frame: false,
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
      const light = current.devices.find((device) => device.did === 'demo-light-1');
      light.online = true;
      light.specLoaded = true;
      light.name = '客厅主灯';
      const brightness = light.properties.find((property) => property.name === 'brightness');
      Object.assign(brightness, {
        format: 'uint8',
        range: [1, 100, 1],
        value: 75,
        status: 'ok',
      });
      Object.assign(
        light.properties.find((property) => property.name === 'color-temperature'),
        {
          range: [2700, 6500, 100],
          value: 4200,
          status: 'ok',
        },
      );
      light.properties.push(
        ...Array.from({ length: 20 }, (_, index) => ({
          ...brightness,
          key: `9.${index + 1}`,
          siid: 9,
          piid: index + 1,
          name: `diagnostic-reading-${index}`,
          description: `设备状态读数 ${index + 1}`,
          access: ['read'],
          value: index,
        })),
      );
      current.devices = [light];
      current.scenes = [];
      current.settings.favoriteIds = [light.did];
      current.settings.zoom = 1;
      const state = (window.__trayDrawer = { reads: 0, writes: [] });
      window.mihome = {
        bootstrap: async () => structuredClone(current),
        onSnapshot: () => () => {},
        refresh: async () => structuredClone(current),
        history: async () => [],
        energyHistory: async () => [],
        messages: async () => [],
        getDevice: async () => {
          state.reads++;
          return structuredClone(light);
        },
        setProperty: async (request) => {
          state.writes.push(request);
          return structuredClone(light);
        },
        saveSettings: async () => structuredClone(current),
        minimize() {},
        close() {},
        showMain() {},
      };
    }, initial);
    const url = new URL(rendererUrl);
    url.searchParams.set('tray', '1');
    await page.goto(url.href);
    await page.locator('.tray-favorites .device-card-main').click();
    const drawer = page.locator('.detail-drawer');
    const body = drawer.locator('.drawer-body');
    const close = drawer.getByRole('button', { name: '关闭详情', exact: true });
    await drawer.getByRole('slider', { name: '亮度', exact: true }).waitFor();
    await drawer.getByRole('slider', { name: '色温', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.__trayDrawer.reads), 1);
    assert.equal(await page.evaluate(() => window.__trayDrawer.writes.length), 0);
    await drawer.evaluate(async (element) => {
      await Promise.all(element.getAnimations().map((animation) => animation.finished));
    });
    const bounds = await drawer.boundingBox();
    const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    const near = (actual, expected) =>
      assert.ok(Math.abs(actual - expected) < 0.5, `${actual} ≈ ${expected}`);
    near(bounds.width, 388);
    near(bounds.x + bounds.width, viewport.width - 8);
    const headerHeight = (await page.locator('.topbar').boundingBox()).height;
    near(bounds.y, 8 + headerHeight);
    near(bounds.height, viewport.height - 16 - headerHeight);
    await application.evaluate(
      ({ BrowserWindow }, id) => BrowserWindow.fromId(id).setContentSize(988, 710),
      id,
    );
    await page.waitForFunction(() => innerWidth > 900);
    await page.waitForFunction(() => {
      const main = document.querySelector('.main-shell').getBoundingClientRect();
      const detail = document.querySelector('.detail-drawer').getBoundingClientRect();
      return detail.x >= main.right - 1;
    });
    const side = await page.locator('.main-shell').boundingBox();
    const detail = await drawer.boundingBox();
    assert.ok(
      detail.x >= side.x + side.width - 1,
      'Expanded detail occupies its own space on the right',
    );
    await page.screenshot({ path: path.join(screenshots, '托盘-右侧扩展详情与统一顶栏.png') });
    await drawer.locator('.other-functions > summary').click();
    const closeBounds = await close.boundingBox();
    const backgroundScroll = await page.locator('.page-content').evaluate((el) => el.scrollTop);
    await body.evaluate((element) => (element.scrollTop = element.scrollHeight));
    assert.ok(await body.evaluate((element) => element.scrollTop > 100));
    assert.deepEqual(await close.boundingBox(), closeBounds, 'Close remains fixed while scrolling');
    assert.equal(
      await page.locator('.page-content').evaluate((element) => element.scrollTop),
      backgroundScroll,
      'The drawer scrolls independently of the quick panel',
    );
    assert.ok(
      await close.evaluate((button) => {
        const rect = button.getBoundingClientRect();
        return button.contains(
          document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
        );
      }),
      'Close stays reachable above the drawer content',
    );
    for (const width of [320, 600]) {
      await application.evaluate(
        ({ BrowserWindow }, { id, width }) => BrowserWindow.fromId(id).setContentSize(width, 710),
        { id, width },
      );
      await page.waitForFunction((width) => Math.abs(innerWidth - width) < 3, width);
      const actualWidth = await page.evaluate(() => innerWidth);
      const resized = await drawer.boundingBox();
      near(resized.width, Math.min(388, actualWidth - 32));
      near(resized.x + resized.width, actualWidth - 8);
      assert.ok(await body.evaluate((element) => element.scrollWidth <= element.clientWidth));
      assert.ok(
        await drawer
          .locator('.device-controls')
          .evaluate((element) => element.scrollWidth <= element.clientWidth),
      );
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (width === 320 && screenshots) {
        await body.evaluate((element) => (element.scrollTop = 0));
        await page.screenshot({
          path: path.join(screenshots, 'MiHome-Windows-托盘设备详情-窄屏.png'),
        });
      }
    }
    await body.evaluate((element) => (element.scrollTop = 0));
    if (screenshots)
      await page.screenshot({ path: path.join(screenshots, 'MiHome-Windows-托盘设备详情.png') });
    await close.click();
    assert.equal(await drawer.count(), 0);
    assert.equal(await page.evaluate(() => window.__trayDrawer.writes.length), 0);
    assert.deepEqual(errors, []);
    console.log(
      JSON.stringify({
        trayDrawer: true,
        fixedClose: true,
        independentScroll: true,
        responsive: [320, 600],
        openReadsOnly: true,
      }),
    );
  } finally {
    await application.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.destroy(), id);
  }
}
