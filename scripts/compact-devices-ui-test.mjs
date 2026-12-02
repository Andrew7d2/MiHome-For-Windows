import assert from 'node:assert/strict';
import path from 'node:path';

export async function testCompactDevicesUi(application, rendererUrl, initial, screenshots) {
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
    await page.addInitScript((snapshot) => {
      const current = structuredClone(snapshot);
      const light = current.devices.find((device) => device.did === 'demo-light-1');
      const plug = current.devices.find((device) => device.kind === 'plug');
      const sensor = current.devices.find((device) => device.did === 'demo-sensor-1');
      const washer = current.devices.find((device) => device.kind === 'washer');
      const climate = current.devices.find((device) => device.kind === 'climate');
      light.name = '快捷灯光';
      plug.name = '快捷插座';
      sensor.name = '快捷温湿度';
      washer.name = '快捷洗衣机';
      climate.name = '快捷空调';
      const power = plug.properties.find((property) => property.name === 'electric-power');
      power.value = 119;
      power.updatedAt = Date.now();
      washer.properties.find((property) => property.name === 'status').value = 2;
      washer.properties.push({
        key: '2.99',
        siid: 2,
        piid: 99,
        name: 'remaining-time',
        description: '剩余时长',
        format: 'uint16',
        unit: 'minute',
        access: ['read'],
        status: 'ok',
        value: 25,
        updatedAt: Date.now(),
      });
      for (const property of sensor.properties) {
        if (property.name === 'temperature') property.value = 23.6;
        if (['humidity', 'relative-humidity'].includes(property.name)) property.value = 57;
      }
      const offline = {
        ...structuredClone(light),
        did: 'offline-light',
        name: '离线灯光',
        online: false,
      };
      const unavailable = { ...structuredClone(plug), did: 'unreadable-plug', name: '未读插座' };
      unavailable.properties.find((property) => property.name === 'on').status = 'unavailable';
      unavailable.properties.find((property) => property.name === 'electric-power').status =
        'unavailable';
      current.devices = [light, plug, sensor, washer, offline, unavailable, climate];
      current.settings.favoriteIds = current.devices.map((device) => device.did);
      current.notices = [];
      current.scenes = [];
      const listeners = new Set();
      const emit = () => {
        listeners.forEach((listener) => listener(structuredClone(current)));
        return structuredClone(current);
      };
      const state = (window.__compactDevices = {
        writes: [],
        finishWrite: null,
        setTheme(theme) {
          current.settings.theme = theme;
          return emit();
        },
        setCached() {
          for (const device of current.devices)
            for (const property of device.properties)
              if (property.format !== 'bool') property.status = 'stale';
          return emit();
        },
        updateReadings() {
          power.value = 126.5;
          power.updatedAt = Date.now();
          return emit();
        },
        finishWasher() {
          washer.properties.find((p) => p.name === 'status').value = 1;
          return emit();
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
        getDevice: async (did) =>
          structuredClone(current.devices.find((device) => device.did === did)),
        setProperty: async (request) => {
          state.writes.push(request);
          await new Promise((resolve) => {
            state.finishWrite = resolve;
          });
          const device = current.devices.find((item) => item.did === request.did);
          const property = device.properties.find(
            (item) => item.siid === request.siid && item.piid === request.piid,
          );
          property.value = request.value;
          emit();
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
    const trayUrl = new URL(rendererUrl);
    trayUrl.searchParams.set('tray', '1');
    await page.goto(trayUrl.href);
    await page.locator('.tray-favorites .device-card.compact').first().waitFor();
    const card = (name) =>
      page
        .locator('.device-card.compact')
        .filter({ has: page.locator('.compact-device-name', { hasText: name }) });
    const heights = await page
      .locator('.tray-favorites .device-card.compact')
      .evaluateAll((cards) => cards.map((item) => item.getBoundingClientRect().height));
    assert.ok(
      heights.every((height) => height >= 84 && height <= 116),
      JSON.stringify(heights),
    );
    assert.equal(await card('快捷灯光').getByRole('switch').count(), 1);
    assert.equal(await card('快捷插座').getByRole('switch').count(), 1);
    assert.match(
      await card('快捷插座').locator('.compact-device-summary').first().innerText(),
      /当前功率 119 W/,
    );
    for (const name of ['快捷洗衣机', '快捷空调']) {
      assert.equal(await card(name).getByRole('switch').count(), 1);
    }
    for (const name of ['快捷温湿度']) {
      assert.equal(await card(name).getByRole('switch').count(), 0);
      assert.equal(await card(name).locator('.compact-device-disclosure').count(), 1);
    }
    const sensorSummary = (
      await card('快捷温湿度').locator('.compact-device-summary').allInnerTexts()
    ).join(' ');
    assert.match(sensorSummary, /23\.6.*°C/);
    assert.match(sensorSummary, /57\s*%/);
    const sensorPosition = await card('快捷温湿度').evaluate((item) => ({
      locationBottom: item.querySelector('.compact-device-location').getBoundingClientRect().bottom,
      summaryTop: item.querySelector('.compact-device-summary').getBoundingClientRect().top,
    }));
    assert.ok(sensorPosition.summaryTop >= sensorPosition.locationBottom);
    const washerSummary = await card('快捷洗衣机')
      .locator('.compact-device-summary')
      .allInnerTexts();
    assert.match(washerSummary.join(' '), /25.*分钟/);
    assert.match(washerSummary.join(' '), /预计.*结束/);
    await card('快捷灯光').locator('.device-card-main').click();
    const drawer = page.locator('.detail-drawer');
    await drawer.getByRole('heading', { name: '快捷灯光', level: 2, exact: true }).waitFor();
    await drawer.getByRole('slider', { name: '亮度', exact: true }).waitFor();
    await drawer.getByRole('slider', { name: '色温', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.__compactDevices.writes.length), 0);
    await drawer.getByRole('button', { name: '关闭详情', exact: true }).click();
    await card('快捷灯光').getByRole('switch').click();
    await page.waitForFunction(() => window.__compactDevices.writes.length === 1);
    assert.equal(
      await card('快捷插座').getByRole('switch').isDisabled(),
      true,
      'Busy cards cannot submit another power write',
    );
    assert.equal(
      await page.locator('.detail-drawer').count(),
      0,
      'A quick switch never opens the drawer',
    );
    await page.evaluate(() => window.__compactDevices.finishWrite());
    await page.waitForFunction(
      () => !document.querySelector('[aria-label="快捷灯光电源"]').disabled,
    );
    assert.equal(await card('快捷灯光').getByRole('switch').getAttribute('aria-checked'), 'false');
    for (const name of ['离线灯光', '未读插座']) {
      assert.equal(await card(name).getByRole('switch').isDisabled(), true);
      await card(name).locator('.device-card-main').click();
      await drawer.getByRole('heading', { name, level: 2, exact: true }).waitFor();
      if (name === '离线灯光') {
        await drawer.getByText('设备离线，暂时无法操作', { exact: true }).waitFor();
        for (const slider of await drawer.getByRole('slider').all()) {
          assert.equal(
            await slider.isDisabled(),
            true,
            'Offline readings stay visible without write controls',
          );
        }
        assert.equal(await drawer.getByRole('switch').isDisabled(), true);
      }
      await drawer.getByRole('button', { name: '关闭详情', exact: true }).click();
    }
    assert.equal(await page.evaluate(() => window.__compactDevices.writes.length), 1);
    await page.locator('.toast').waitFor({ state: 'hidden' });
    await page.screenshot({ path: path.join(screenshots, 'compact-tray-devices.png') });
    await application.evaluate(
      ({ BrowserWindow }, windowId) => BrowserWindow.fromId(windowId).setContentSize(1280, 900),
      id,
    );
    const homeUrl = new URL(rendererUrl);
    homeUrl.searchParams.delete('tray');
    await page.goto(homeUrl.href);
    await page.locator('.favorites-panel .device-card.compact').first().waitFor();
    assert.equal(
      await page.locator('.favorites-panel .device-card.compact').count(),
      7,
      'All favorites remain visible beyond the former six-card limit',
    );
    const homeHeights = await page
      .locator('.favorites-panel .device-card.compact')
      .evaluateAll((cards) => cards.map((item) => item.getBoundingClientRect().height));
    assert.ok(
      homeHeights.every((height) => height >= 100 && height <= 116),
      JSON.stringify(homeHeights),
    );
    await page.locator('.sidebar .nav-item').filter({ hasText: /^设备/ }).click();
    const fullCard = page.locator('.devices-grid .device-card:not(.compact)').first();
    await fullCard.waitFor();
    assert.ok(
      (await fullCard.boundingBox()).height > 150,
      'Normal device cards retain their full layout',
    );
    assert.equal(await fullCard.locator('.power-button').count(), 1);
    const full = (name) =>
      page.locator('.devices-grid .device-card:not(.compact)').filter({
        has: page.getByRole('heading', { name, exact: true }),
      });
    assert.match(
      await full('快捷插座').locator('.device-card-readings').innerText(),
      /当前功率 119 W/,
    );
    assert.match(
      await full('快捷温湿度').locator('.device-card-readings').innerText(),
      /23\.6°C.*57%/,
    );
    assert.match(
      await full('快捷洗衣机').locator('.device-card-readings').innerText(),
      /25 分钟[\s\S]*预计.*结束/,
    );
    assert.match(
      await full('未读插座').locator('.device-card-readings').innerText(),
      /当前功率 暂不可读/,
    );
    const placement = await full('快捷插座').evaluate((element) => ({
      roomBottom: element.querySelector('.device-card-main p').getBoundingClientRect().bottom,
      infoTop: element.querySelector('.device-card-readings').getBoundingClientRect().top,
    }));
    assert.ok(placement.infoTop >= placement.roomBottom);
    await page.evaluate(() => window.__compactDevices.updateReadings());
    await page.waitForFunction(() =>
      [...document.querySelectorAll('.device-card-reading')].some((element) =>
        element.textContent.includes('126.5 W'),
      ),
    );
    assert.equal(await page.evaluate(() => window.__compactDevices.writes.length), 0);
    await page.screenshot({
      path: path.join(screenshots, '设备卡片-功率温湿度与洗衣剩余时间.png'),
    });
    await page.evaluate(() => window.__compactDevices.finishWasher());
    await page.waitForFunction(
      () =>
        ![...document.querySelectorAll('.device-card-readings')].some((el) =>
          el.textContent.includes('剩余 25'),
        ),
    );
    assert.doesNotMatch(
      await full('快捷洗衣机').locator('.device-card-readings').innerText(),
      /剩余|预计/,
    );
    await page.evaluate(() => window.__compactDevices.setCached());
    await page.locator('.sidebar .nav-item').filter({ hasText: /^首页/ }).click();
    assert.doesNotMatch(await page.locator('.favorites-panel').innerText(), /上次读数/);
    assert.equal(await page.locator('.compact-device-summary.stale').count(), 0);
    for (const name of ['快捷空调', '快捷洗衣机'])
      assert.equal(await card(name).getByRole('switch').count(), 1);
    await application.evaluate(
      ({ BrowserWindow }, id) => BrowserWindow.fromId(id).setContentSize(1680, 1000),
      id,
    );
    for (const theme of ['light', 'dark']) {
      await page.evaluate((theme) => window.__compactDevices.setTheme(theme), theme);
      await page.waitForFunction(
        (theme) => document.documentElement.dataset.theme === theme,
        theme,
      );
      await page.locator('.sidebar .nav-item').filter({ hasText: /^设置/ }).click();
      const widths = await page.locator('.settings-page').evaluate((element) => ({
        page: element.getBoundingClientRect().width,
        available:
          element.parentElement.clientWidth -
          parseFloat(getComputedStyle(element.parentElement).paddingLeft) -
          parseFloat(getComputedStyle(element.parentElement).paddingRight),
      }));
      assert.ok(Math.abs(widths.page - widths.available) < 2, JSON.stringify(widths));
      await page.mouse.move(0, 0);
      await page.screenshot({
        path: path.join(screenshots, `2.1.6.3-设置-${theme}.png`),
        animations: 'disabled',
      });
      await page.locator('.sidebar .nav-item').filter({ hasText: /^首页/ }).click();
      await page.locator('.favorites-panel').scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      await page.screenshot({
        path: path.join(screenshots, `2.1.6.3-常用设备-${theme}.png`),
        animations: 'disabled',
      });
    }
    assert.deepEqual(errors, []);
    console.log(
      JSON.stringify({
        compactDevices: true,
        compactSummary: true,
        quickSwitchOnly: true,
        openDoesNotWrite: true,
        unreadableSwitchDisabled: true,
      }),
    );
  } finally {
    await application.evaluate(
      ({ BrowserWindow }, windowId) => BrowserWindow.fromId(windowId)?.destroy(),
      id,
    );
  }
}
