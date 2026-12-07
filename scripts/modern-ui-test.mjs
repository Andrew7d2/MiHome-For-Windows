import assert from 'node:assert/strict';
import path from 'node:path';

export async function testModernUi(application, rendererUrl, initial, screenshots) {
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
  try {
    await page.addInitScript((initial) => {
      const current = structuredClone(initial),
        listeners = new Set();
      current.settings.deviceOrders = {};
      current.settings.controlOrders = {};
      const light = current.devices.find((d) => d.did === 'demo-light-1');
      const brightness = light.properties.find((p) => p.name === 'brightness');
      Object.assign(brightness, { format: 'uint16', range: [1, 65535, 1], value: 65535 });
      current.homes.push({ id: 'second-home', name: '另一个家', rooms: [] });
      const battery = {
        key: '3.1',
        siid: 3,
        piid: 1,
        name: 'battery-level',
        description: '电池电量',
        format: 'uint8',
        access: ['read'],
        unit: 'percentage',
        range: [0, 100, 1],
        value: 65,
        status: 'ok',
        updatedAt: Date.now(),
      };
      current.devices.push({
        did: 'fixture-wireless',
        name: '无线开关',
        model: 'lumi.sensor_switch.aq2',
        online: true,
        kind: 'switch',
        roomName: '客厅',
        properties: [battery],
        actions: [],
        specLoaded: true,
      });
      const purifier = current.devices.find((d) => d.kind === 'purifier');
      purifier.properties.push({
        ...battery,
        key: '9.1',
        siid: 9,
        piid: 1,
        name: 'filter-tag-sn',
        description: '滤芯标签SN',
        format: 'string',
        value: 'fixture-secret-tag',
        unit: 'none',
      });
      const state = (window.__modern = { writes: [], failNext: false });
      const emit = () => {
        listeners.forEach((fn) => fn(structuredClone(current)));
        return structuredClone(current);
      };
      window.mihome = {
        bootstrap: async () => structuredClone(current),
        onSnapshot: (fn) => {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
        selectHome: async (homeId) => {
          current.homeId = homeId;
          return emit();
        },
        saveSettings: async (settings) => {
          current.settings = structuredClone(settings);
          return emit();
        },
        refresh: async () => emit(),
        getDevice: async (did) => structuredClone(current.devices.find((d) => d.did === did)),
        setProperty: async (request) => {
          state.writes.push(request);
          await new Promise((resolve) => setTimeout(resolve, 100));
          if (state.failNext) {
            state.failNext = false;
            throw new Error('测试：设备暂未确认，请刷新核对');
          }
          const device = current.devices.find((d) => d.did === request.did);
          const p = device.properties.find(
            (p) => p.siid === request.siid && p.piid === request.piid,
          );
          p.value = request.value;
          p.updatedAt = Date.now();
          p.status = 'ok';
          emit();
          return structuredClone(device);
        },
        history: async () => [
          { did: light.did, key: 'power', value: 20, at: Date.now(), source: 'local' },
        ],
        minimize() {},
        close() {},
        showMain() {},
      };
    }, initial);
    await page.goto(rendererUrl);
    await page.waitForSelector('.device-card');
    const navigate = async (name) =>
      page
        .locator('.sidebar .nav-item')
        .filter({ hasText: new RegExp('^' + name) })
        .click();
    const settled = () =>
      page.waitForFunction(
        () => !document.querySelector('.topbar-actions button[aria-label="刷新设备"]')?.disabled,
      );
    const writeCount = () => page.evaluate(() => window.__modern.writes.length);
    const drawer = page.locator('.detail-drawer');
    const close = () => drawer.getByRole('button', { name: '关闭详情', exact: true }).click();

    assert.equal(await page.locator('select').count(), 0);
    const homes = page.getByRole('combobox', { name: '选择家庭' });
    await homes.click();
    await page.getByRole('listbox', { name: '选择家庭' }).waitFor();
    await page.screenshot({ path: path.join(screenshots, 'MiHome-Windows-家庭选择.png') });
    await homes.press('ArrowDown');
    await homes.press('Enter');
    await page.waitForFunction(() =>
      document.querySelector('[aria-label="选择家庭"]')?.textContent.includes('另一个家'),
    );
    await homes.click();
    await homes.press('Home');
    await homes.press('Enter');
    await page.waitForFunction(() =>
      document.querySelector('[aria-label="选择家庭"]')?.textContent.includes('我的家'),
    );
    await homes.click();
    await homes.press('Escape');
    assert.equal(await page.locator('.select-menu').count(), 0);

    await navigate('设备');
    await page.getByRole('button', { name: '调整顺序', exact: true }).click();
    await page.getByRole('button', { name: '下移 客厅主灯', exact: true }).click();
    await settled();
    assert.equal(
      await page.locator('.devices-grid .device-card h3').nth(1).innerText(),
      '客厅主灯',
    );
    const devices = page.locator('.reorder-device');
    const wirelessIndex = (await devices.count()) - 2;
    await devices.filter({ hasText: '无线开关' }).dragTo(devices.nth(wirelessIndex));
    await settled();
    assert.equal(
      await page.locator('.devices-grid .device-card h3').nth(wirelessIndex).innerText(),
      '无线开关',
    );
    assert.equal(await writeCount(), 0, 'Sorting must not control any device');
    await page.getByRole('button', { name: '完成排序', exact: true }).click();
    await page.evaluate(() => window.mihome.refresh());
    assert.equal(
      await page.locator('.devices-grid .device-card h3').nth(wirelessIndex).innerText(),
      '无线开关',
    );

    await page
      .locator('.device-card')
      .filter({ hasText: '客厅主灯' })
      .locator('.device-card-main')
      .click();
    const brightness = drawer.getByRole('slider', { name: '亮度', exact: true });
    await brightness.waitFor();
    assert.match(await brightness.locator('..').innerText(), /100/);
    assert.ok(!(await drawer.innerText()).includes('65535 %'));
    await brightness.fill('32768');
    assert.equal(await writeCount(), 0, 'Dragging updates only a local draft');
    await brightness.press('Tab');
    await settled();
    assert.equal(await writeCount(), 1, 'Release sends exactly one request');
    assert.equal(
      await page.evaluate(() => window.__modern.writes[0].value),
      32768,
      '16-bit write must keep raw units',
    );
    assert.match(await brightness.locator('..').innerText(), /50/);
    const power = drawer.getByRole('switch', { name: '开关', exact: true });
    await power.dblclick();
    await settled();
    assert.equal(await writeCount(), 2, 'Rapid clicks cannot duplicate a write');
    assert.equal(await power.getAttribute('aria-checked'), 'false');
    assert.equal(await page.evaluate(() => typeof window.__modern.writes[1].value), 'boolean');
    assert.equal(await page.locator('.confirmation-modal').count(), 0);

    await page.evaluate(() => {
      window.__modern.failNext = true;
    });
    await brightness.fill('16384');
    await brightness.press('Tab');
    await settled();
    await page.locator('.error-banner').waitFor();
    assert.equal(
      await brightness.inputValue(),
      '32768',
      'Failed writes revert the draft to the real reading',
    );
    assert.equal(await writeCount(), 3);
    await page.waitForTimeout(250);
    assert.equal(await writeCount(), 3, 'A failed write is not silently retried');
    await page.getByRole('button', { name: '关闭错误提示' }).click();
    const color = drawer.getByRole('slider', { name: '色温', exact: true });
    await color.fill('4500');
    await color.press('Tab');
    await settled();
    assert.equal(await page.evaluate(() => window.__modern.writes.at(-1).value), 4500);
    await brightness.scrollIntoViewIfNeeded();
    const bounds = await brightness.boundingBox();
    const beforeDrag = await writeCount();
    await page.mouse.move(bounds.x + bounds.width * 0.25, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width * 0.7, bounds.y + bounds.height / 2, {
      steps: 8,
    });
    assert.equal(await writeCount(), beforeDrag, 'Mouse movement must not flood the device');
    await page.mouse.up();
    await settled();
    assert.equal(await writeCount(), beforeDrag + 1, 'A mouse drag submits once on release');
    const draggedValue = await page.evaluate(() => window.__modern.writes.at(-1).value);
    assert.ok(draggedValue > 32768 && draggedValue <= 65535);
    await page.screenshot({ path: path.join(screenshots, 'MiHome-Windows-滑动控制.png') });
    await drawer.getByRole('button', { name: '调整顺序', exact: true }).click();
    await drawer.getByRole('button', { name: '上移 亮度', exact: true }).click();
    await settled();
    assert.match(await drawer.locator('.writable-property > label').first().innerText(), /亮度/);
    await drawer.getByRole('button', { name: '完成排序', exact: true }).click();
    await close();

    await navigate('耗材');
    await page.locator('.maintenance-panel').first().waitFor();
    assert.equal(await page.locator('.maintenance-panel').count(), 2);
    await page.locator('.maintenance-card').filter({ hasText: '无线开关' }).waitFor();
    assert.match(
      await page.locator('.maintenance-card').filter({ hasText: '无线开关' }).innerText(),
      /65/,
    );
    assert.ok(!(await page.locator('.page-content').innerText()).includes('滤芯标签SN'));
    assert.ok(!(await page.locator('.page-content').innerText()).includes('fixture-secret-tag'));
    await page.screenshot({ path: path.join(screenshots, 'MiHome-Windows-电池与耗材.png') });
    await navigate('电量');
    const history = page.getByRole('combobox', { name: '选择历史属性' });
    await history.waitFor();
    assert.equal(
      await page.locator('.data-property-row').filter({ hasText: '无线开关' }).count(),
      0,
    );
    await history.click();
    await page.getByRole('listbox', { name: '选择历史属性' }).waitFor();
    await history.press('Escape');
    await navigate('设置');
    await page.locator('#zoom').waitFor();
    assert.equal(await page.getByRole('button', { name: '体验演示', exact: true }).count(), 0);
    await page.locator('#zoom').click();
    await page.getByRole('option', { name: '125%', exact: true }).click();
    assert.equal(await page.locator('#zoom').innerText(), '125%');
    assert.equal(await page.locator('select').count(), 0);
    console.log(
      JSON.stringify({
        modernUiPassed: true,
        checks: [
          'custom dropdown keyboard',
          'grouped batteries and consumables',
          '16-bit brightness',
          'single-click switch',
          'single-release slider',
          'write failure reset',
          'device drag sort',
          'control sort',
          'no settings demo',
        ],
      }),
    );
  } finally {
    await application.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.destroy(), id);
  }
}
