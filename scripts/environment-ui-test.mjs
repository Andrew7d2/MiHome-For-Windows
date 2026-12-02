import assert from 'node:assert/strict';
import path from 'node:path';

export async function testEnvironmentUi(application, rendererUrl, initial, screenshots) {
  const now = Date.now();
  const snapshot = structuredClone(initial);
  snapshot.devices = snapshot.devices.filter((device) =>
    ['demo-sensor-1', 'demo-sensor-2', 'demo-purifier'].includes(device.did),
  );
  for (const device of snapshot.devices)
    for (const property of device.properties) property.updatedAt = now;
  const property = (piid, name, value, unit) => ({
    key: `2.${piid}`,
    siid: 2,
    piid,
    name,
    description: name,
    value,
    unit,
    format: 'float',
    access: ['read'],
    status: 'ok',
    updatedAt: now,
  });
  const purifier = snapshot.devices.find((device) => device.kind === 'purifier');
  purifier.model = 'xiaomi.airp.mp5';
  purifier.properties = [
    property(1, 'pm2.5-density', 12, undefined),
    property(2, 'pm10-density', 1, undefined),
  ];
  snapshot.devices.push({
    did: 'fixture-air-monitor',
    name: '树色空气检测仪',
    model: 'shuse.airm.ss006',
    kind: 'sensor',
    online: true,
    homeId: snapshot.homeId,
    roomName: '客厅',
    properties: [
      property(1001, 'temperature', 27, 'celsius'),
      property(1008, 'relative-humidity', 60, 'percentage'),
      property(1029, 'co2-density', 650, 'ppm'),
      property(1030, 'hcho-density', 0.02, 'mg/m3'),
      property(1031, 'tvoc-density', 0.12, 'mg/m3'),
    ],
    actions: [],
    specLoaded: true,
  });
  const history = [];
  for (const device of snapshot.devices)
    for (const [key, value] of device.did === 'fixture-air-monitor'
      ? [
          ['co2', 650],
          ['formaldehyde', 0.02],
          ['tvoc', 0.12],
        ]
      : device.kind === 'purifier'
        ? [
            ['pm2.5', 12],
            ['dust', 1],
          ]
        : [
            ['temperature', device.did === 'demo-sensor-1' ? 24.3 : 25.1],
            ['humidity', 58],
          ])
      for (const minutes of [12, 7, 2])
        history.push({
          did: device.did,
          key,
          value,
          at: now - minutes * 60_000,
          source: 'cloud',
        });
  const opened = application.waitForEvent('window');
  const windowId = await application.evaluate(async ({ BrowserWindow }) => {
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
  try {
    await page.addInitScript(
      ({ snapshot, history }) => {
        let current = structuredClone(snapshot);
        const listeners = new Set();
        const emit = () => {
          for (const listener of listeners) listener(structuredClone(current));
          return structuredClone(current);
        };
        window.__environmentFixture = {
          writes: 0,
          setTheme(theme) {
            current.settings.theme = theme;
            emit();
          },
          cacheSensor() {
            const sensor = current.devices.find((device) => device.did === 'demo-sensor-1');
            sensor.online = false;
            for (const property of sensor.properties) {
              property.status = 'stale';
              property.updatedAt = Date.now() - 3_600_000;
            }
            emit();
          },
        };
        window.mihome = {
          bootstrap: async () => structuredClone(current),
          onSnapshot: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
          refresh: async () => emit(),
          getDevice: async (did) =>
            structuredClone(current.devices.find((device) => device.did === did)),
          history: async () => structuredClone(history),
          energyHistory: async () => [],
          messages: async () => [],
          saveSettings: async (settings) => {
            current.settings = settings;
            return emit();
          },
          setProperty: async () => {
            window.__environmentFixture.writes++;
            throw new Error('环境页不得写入设备');
          },
          minimize() {},
          close() {},
          showMain() {},
        };
      },
      { snapshot, history },
    );
    await page.goto(rendererUrl);
    await page.locator('.sidebar .nav-item').filter({ hasText: /^环境/ }).click();
    await page.locator('.environment-sensor-grid').waitFor();
    assert.equal(
      await page.locator('.environment-sensor-grid .environment-device-card').count(),
      2,
    );
    const sensorText = (
      await page.locator('.environment-sensor-grid .environment-reading strong').allTextContents()
    ).join(' ');
    assert.match(sensorText, /24\.3/);
    assert.match(sensorText, /25\.1/);
    assert.ok(!sensorText.includes('27'));
    const airText = await page.locator('.environment-air-grid').innerText();
    for (const value of ['650', '0.02', '0.12', '12']) assert.ok(airText.includes(value));
    assert.ok(airText.includes('PM2.5') && airText.includes('粉尘'));
    const lines = page.locator('.environment-chart g[data-device]');
    await lines.first().waitFor();
    assert.equal(await lines.count(), 2);
    await page.locator('.environment-chart-legend button').first().click();
    assert.equal(await lines.count(), 1);
    await page.locator('.environment-chart-legend button').first().click();
    assert.equal(await lines.count(), 2);
    const chart = page.locator('.environment-chart');
    await chart.scrollIntoViewIfNeeded();
    const point = await chart.locator('g[data-device="demo-sensor-1"] circle').last().boundingBox();
    await page.mouse.move(point.x + point.width / 2, point.y + point.height / 2);
    const tooltip = page.locator('.environment-chart-tooltip');
    await tooltip.waitFor();
    assert.match(await tooltip.innerText(), /24\.3/);
    assert.match(await tooltip.innerText(), /设备云端记录/);
    assert.equal(await page.locator('.environment-chart-cursor path').count(), 1);
    if (screenshots)
      await page
        .locator('.environment-trends')
        .screenshot({ path: path.join(screenshots, '2.1.6.1-环境趋势悬浮详情.png') });
    await page.mouse.move(2, 2);
    await tooltip.waitFor({ state: 'hidden' });
    await chart.focus();
    await tooltip.waitFor();
    await chart.press('End');
    assert.match(await tooltip.innerText(), /25\.1/);
    await chart.press('ArrowLeft');
    assert.match(await tooltip.innerText(), /24\.3/);
    await chart.press('Escape');
    await tooltip.waitFor({ state: 'hidden' });
    for (const [name, count] of [
      ['湿度', 2],
      ['PM2.5', 1],
      ['粉尘', 1],
      ['CO₂', 1],
      ['甲醛', 1],
      ['TVOC', 1],
      ['温度', 2],
    ]) {
      await page.getByRole('combobox', { name: '环境趋势指标', exact: true }).click();
      await page.getByRole('option', { name, exact: true }).click();
      assert.equal(await tooltip.count(), 0, 'Changing metrics clears the previous hover');
      assert.equal(await lines.count(), count);
      assert.ok(
        !(await page.locator('.environment-chart').getAttribute('aria-label')).includes('NaN'),
      );
    }
    await page.evaluate(() => window.__environmentFixture.cacheSensor());
    await page.evaluate(() => window.__environmentFixture.setTheme('dark'));
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await page.evaluate(async () => {
      await Promise.all(
        document
          .getAnimations()
          .filter((a) => a.effect?.getTiming().iterations !== Infinity)
          .map((a) => a.finished.catch(() => {})),
      );
    });
    await page.locator('.environment-trends').scrollIntoViewIfNeeded();
    const darkPoint = await chart
      .locator('g[data-device="demo-sensor-1"] circle')
      .last()
      .boundingBox();
    await page.mouse.move(darkPoint.x + darkPoint.width / 2, darkPoint.y + darkPoint.height / 2);
    await tooltip.waitFor();
    const tooltipTone = await tooltip.evaluate((n) =>
      getComputedStyle(n).backgroundColor.match(/\d+/g).map(Number),
    );
    assert.ok(
      tooltipTone[0] === tooltipTone[1] && tooltipTone[1] === tooltipTone[2] && tooltipTone[0] < 70,
    );
    if (screenshots)
      await page.screenshot({ path: path.join(screenshots, '2.1.6.1-深色环境趋势悬浮详情.png') });
    await chart.focus();
    await chart.press('Escape');
    assert.doesNotMatch(await page.locator('.environment-sensor-grid').innerText(), /上次读数/);
    assert.match(await page.locator('.environment-sensor-grid').innerText(), /24\.3°C/);
    assert.equal(await page.evaluate(() => window.__environmentFixture.writes), 0);
    if (screenshots)
      await page.screenshot({
        path: path.join(screenshots, 'MiHome-Windows-环境总览.png'),
        fullPage: true,
      });
    await application.evaluate(
      ({ BrowserWindow }, id) => BrowserWindow.fromId(id).setSize(860, 780),
      windowId,
    );
    await page.waitForFunction(() => window.innerWidth <= 860);
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
      ),
    );
    assert.deepEqual(errors, []);
  } finally {
    await application.evaluate(
      ({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.destroy(),
      windowId,
    );
  }
}
