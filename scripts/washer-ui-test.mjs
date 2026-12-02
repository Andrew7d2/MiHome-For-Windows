import assert from 'node:assert/strict';
import path from 'node:path';

export async function testWasherUi(application, rendererUrl, initial, screenshots) {
  const opened = application.waitForEvent('window');
  const id = await application.evaluate(async ({ BrowserWindow }) => {
    const window = new BrowserWindow({
      width: 1360,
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
  try {
    await page.addInitScript((snapshot) => {
      const current = structuredClone(snapshot);
      const device = current.devices.find((d) => d.kind === 'washer');
      device.name = '运行中的洗衣机';
      device.online = true;
      device.specLoaded = true;
      const status = device.properties.find((p) => p.name === 'status');
      Object.assign(status, {
        value: 3,
        status: 'ok',
        updatedAt: Date.now(),
        values: ['关机', '待机中', '暂停中', '工作中', '预约中', '洗涤完成'].map(
          (description, value) => ({ description, value }),
        ),
      });
      device.properties.push(
        {
          ...status,
          key: '2.4',
          piid: 4,
          name: 'left-time',
          description: '剩余工作时间',
          unit: 'minutes',
          value: 92,
          values: undefined,
          range: [0, 1440, 1],
        },
        {
          ...status,
          key: '2.20',
          piid: 20,
          name: 'run-status',
          value: 6,
          values: [{ value: 6, description: '主洗中' }],
        },
      );
      device.actions = [
        { siid: 2, aiid: 1, name: 'start-wash', description: '开始洗涤', in: [], out: [] },
        { siid: 2, aiid: 2, name: 'pause', description: '暂停', in: [], out: [] },
        { siid: 2, aiid: 3, name: 'stop-washing', description: '停止洗涤', in: [], out: [] },
      ];
      current.devices = [device];
      current.scenes = [];
      current.settings.favoriteIds = [device.did];
      const listeners = new Set();
      const emit = () => {
        listeners.forEach((fn) => fn(structuredClone(current)));
        return structuredClone(current);
      };
      const state = (window.__washerUi = {
        actions: [],
        writes: [],
        reads: 0,
        fail: false,
        setState(value) {
          status.value = value;
          status.updatedAt = Date.now();
          emit();
        },
      });
      window.mihome = {
        bootstrap: async () => structuredClone(current),
        onSnapshot: (fn) => {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
        refresh: async () => emit(),
        history: async () => [],
        energyHistory: async () => [],
        messages: async () => [],
        getDevice: async () => {
          state.reads++;
          return structuredClone(device);
        },
        invokeAction: async (did, siid, aiid, input) => {
          state.actions.push({ did, siid, aiid, input });
          if (state.fail) throw Error('停止测试失败');
          state.setState(aiid === 2 ? 2 : 0);
          return structuredClone(device);
        },
        setProperty: async (request) => {
          state.writes.push(request);
          return structuredClone(device);
        },
        saveSettings: async (settings) => {
          current.settings = settings;
          return emit();
        },
        minimize() {},
        close() {},
        showMain() {},
      };
    }, initial);
    await page.goto(rendererUrl);
    const tile = page.locator('.home-status-tile.status-washer');
    await tile.waitFor();
    assert.match(await tile.innerText(), /1 台运行中/);
    const card = page.locator('.device-card.compact').filter({ hasText: '运行中的洗衣机' });
    assert.match(await card.innerText(), /剩余 92 分钟/);
    assert.match(await card.innerText(), /预计.*结束/);
    await card.locator('.device-card-main').click();
    const drawer = page.locator('.detail-drawer');
    const notice = drawer.getByRole('status', { name: '洗衣机运行状态' });
    await notice.waitFor();
    assert.match(await notice.innerText(), /正在运行/);
    assert.match(await notice.innerText(), /主洗中/);
    assert.match(await notice.innerText(), /92 分钟/);
    assert.match(await notice.innerText(), /预计结束时间/);
    assert.equal(
      await drawer
        .locator('.device-controls')
        .evaluate((el) => el.firstElementChild.classList.contains('washer-running-notice')),
      true,
    );
    assert.equal(await drawer.locator('.washer-plan-details').getAttribute('open'), null);
    const pause = drawer.getByRole('button', { name: '暂停', exact: true });
    const stop = drawer.getByRole('button', { name: '停止运行', exact: true });
    const [a, b] = await Promise.all([pause.boundingBox(), stop.boundingBox()]);
    assert.ok(Math.abs(a.y - b.y) < 1 && a.x + a.width <= b.x, 'Pause and stop sit side by side');
    assert.equal(
      await drawer.locator('.other-functions').getByText('停止洗涤', { exact: true }).count(),
      0,
    );
    assert.deepEqual(
      await page.evaluate(() => [
        window.__washerUi.actions.length,
        window.__washerUi.writes.length,
      ]),
      [0, 0],
    );
    await page.screenshot({ path: path.join(screenshots, '洗衣机-首页运行卡片与顶部提醒.png') });
    await stop.click();
    await page.locator('.confirmation-modal').waitFor();
    assert.equal(await page.evaluate(() => window.__washerUi.actions.length), 0);
    await page
      .locator('.confirmation-modal')
      .getByRole('button', { name: '取消', exact: true })
      .click();
    assert.equal(await page.evaluate(() => window.__washerUi.actions.length), 0);
    await pause.click();
    await page.locator('.confirmation-modal .button.primary').click();
    await page.waitForFunction(
      () => document.querySelector('.washer-running-notice strong')?.textContent === '已暂停',
    );
    assert.match(await notice.innerText(), /恢复运行后更新/);
    await page.evaluate(() => window.__washerUi.setState(3));
    await stop.click();
    await page.locator('.confirmation-modal .button.primary').click();
    await notice.waitFor({ state: 'hidden' });
    assert.equal(await tile.count(), 0);
    assert.deepEqual(
      await page.evaluate(() => window.__washerUi.actions.map((a) => [a.siid, a.aiid, a.input])),
      [
        [2, 2, []],
        [2, 3, []],
      ],
    );
    assert.equal(await page.evaluate(() => window.__washerUi.writes.length), 0);
    await page.evaluate(() => window.__washerUi.setState(3));
    await notice.waitFor();
    await application.evaluate(
      ({ BrowserWindow }, id) => BrowserWindow.fromId(id).setSize(600, 710),
      id,
    );
    await page.waitForFunction(() => innerWidth <= 600);
    await page.screenshot({ path: path.join(screenshots, '洗衣机-紧凑详情与暂停停止.png') });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert.deepEqual(errors, []);
  } finally {
    await application.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.destroy(), id);
  }
}
