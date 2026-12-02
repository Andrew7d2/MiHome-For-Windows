import assert from 'node:assert/strict';
import path from 'node:path';

export async function testEnergyUi(application, rendererUrl, initial, screenshots) {
  const opened = application.waitForEvent('window');
  const windowId = await application.evaluate(async ({ BrowserWindow }) => {
    const window = new BrowserWindow({
      width: 1400,
      height: 1000,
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
    await page.addInitScript((initialSnapshot) => {
      const now = Date.now();
      const today = new Date(now);
      today.setHours(0, 0, 0, 0);
      const atDay = (offset) => {
        const date = new Date(today);
        date.setDate(date.getDate() + offset);
        return date.getTime();
      };
      const prop = (key, name, unit, value, description = name) => ({
        key,
        siid: Number(key.split('.')[0]),
        piid: Number(key.split('.')[1]),
        name,
        description,
        unit,
        value,
        format: 'float',
        access: ['read'],
        status: 'ok',
        updatedAt: now,
      });
      const makeDevice = (did, name, properties) => ({
        did,
        name,
        model: 'cuco.plug.v3',
        kind: 'plug',
        homeId: initialSnapshot.homeId,
        roomName: '卧室',
        online: true,
        properties,
        actions: [],
        specLoaded: true,
      });
      const current = structuredClone(initialSnapshot);
      current.mode = 'live';
      current.account = { id: 'fixture-energy-user', name: '用电测试' };
      current.settings.electricityPrice = 0.5;
      delete current.settings.electricityTariff;
      current.devices = [
        makeDevice('energy-a', '智能计量插座', [
          prop('3.1', 'electric-power', 'watt', 100, '功率'),
          prop('3.2', 'voltage', 'volt', 220, '电压'),
          prop('3.3', 'electric-current', 'ampere', 0.5, '电流'),
          prop('3.4', 'electric-energy', 'kWh', 321, '累计用电'),
          prop('3.5', 'power-protection', 'watt', 3000, '保护阈值'),
        ]),
        makeDevice('energy-b', '空调计量', [prop('4.1', 'electric-power', 'watt', 40, '功率')]),
        { ...makeDevice('energy-c', '热水器插座', []), online: false },
        { ...makeDevice('energy-d', '加湿器插座', []), online: false },
        makeDevice('energy-e', '小太阳插座', [prop('3.1', 'electric-power', 'watt', 0, '功率')]),
        {
          ...makeDevice('battery-device', '无线开关电池', [
            prop('2.1', 'battery-level', 'percentage', 80, '电池电量'),
          ]),
          kind: 'switch',
          model: 'lumi.sensor_switch.aq2',
        },
      ];
      current.notices = [];
      const listeners = new Set();
      const daily = [
        ...[
          [-7, 1],
          [-6, 2],
          [-5, 0],
          [-3, 4],
          [-2, 1],
          [-1, 3],
          [0, 2],
        ].map(([offset, kwh]) => ({ at: atDay(offset), did: 'energy-a', kwh, source: 'cloud' })),
        { at: atDay(0), did: 'energy-b', kwh: 1, source: 'cloud' },
        { at: atDay(-1), did: 'energy-b', kwh: 2, source: 'cloud' },
        { at: atDay(0), did: 'energy-a', kwh: 0.2, source: 'local' },
      ];
      const state = (window.__energyUiTest = {
        reads: 0,
        writes: 0,
        energyCalls: [],
        historyCalls: 0,
        orderWrites: 0,
        holdRefresh: false,
        omitSecondMeter: false,
        partialResponses: 0,
        pendingReads: { energy: 0, history: 0 },
        today: today.getTime(),
        missingAt: atDay(-4),
        zeroAt: atDay(-5),
        monthKwh: daily
          .filter(
            (point) =>
              point.source === 'cloud' &&
              new Date(point.at).getMonth() === today.getMonth() &&
              new Date(point.at).getFullYear() === today.getFullYear(),
          )
          .reduce((sum, point) => sum + point.kwh, 0),
      });
      const emit = () => {
        listeners.forEach((listener) => listener(structuredClone(current)));
        return structuredClone(current);
      };
      const pending = { energy: [], history: [] };
      const delayRefreshRead = async (key) => {
        if (!state.holdRefresh) return;
        state.pendingReads[key]++;
        await new Promise((resolve) => pending[key].push(resolve));
        state.pendingReads[key]--;
      };
      state.startDelayedRefresh = () => {
        state.holdRefresh = true;
        current.lastSync = Math.max(Date.now(), (current.lastSync ?? 0) + 1);
        emit();
      };
      state.releasePartialRefresh = () => {
        state.holdRefresh = false;
        state.omitSecondMeter = true;
        for (const key of ['energy', 'history'])
          for (const release of pending[key].splice(0)) release();
      };
      window.mihome = {
        bootstrap: async () => structuredClone(current),
        onSnapshot: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        refresh: async () => emit(),
        messages: async () => [],
        energyHistory: async (days) => {
          state.energyCalls.push(days);
          await delayRefreshRead('energy');
          const rows = state.omitSecondMeter
            ? daily.filter((point) => point.did !== 'energy-b')
            : daily;
          if (state.omitSecondMeter) state.partialResponses++;
          return structuredClone(rows);
        },
        history: async () => {
          state.historyCalls++;
          await delayRefreshRead('history');
          return [10, 5, 0].map((minutes, index) => ({
            at: now - minutes * 60_000,
            did: 'energy-a',
            key: 'power',
            value: [100, 90, 100][index],
            source: 'local',
          }));
        },
        getDevice: async (did) => {
          state.reads++;
          return structuredClone(current.devices.find((device) => device.did === did));
        },
        setProperty: async () => {
          state.writes++;
          throw new Error('Energy dashboard must remain read-only');
        },
        saveSettings: async (settings) => {
          state.orderWrites++;
          current.settings = settings;
          return emit();
        },
        minimize() {},
        close() {},
        showMain() {},
      };
    }, initial);
    await page.goto(rendererUrl);
    await page.locator('.sidebar .nav-item').filter({ hasText: /^电量/ }).first().click();
    await page.waitForSelector('.energy-day-bar');
    await page.waitForFunction(() => window.__energyUiTest.energyCalls.length > 0);
    await page.waitForFunction(
      () =>
        document
          .querySelector('.energy-metrics .metric-card strong')
          ?.textContent?.replace(/\s/g, '') === '3度',
    );
    const metrics = page.locator('.energy-metrics .metric-card');
    assert.deepEqual(await metrics.locator('p').allTextContents(), [
      '今日用电',
      '今日电费',
      '本月用电',
      '本月电费',
    ]);
    const monthKwh = await page.evaluate(() => window.__energyUiTest.monthKwh);
    assert.equal(
      Number(
        (await metrics.filter({ hasText: '本月用电' }).locator('strong').innerText()).replace(
          /[^\d.]/g,
          '',
        ),
      ),
      monthKwh,
    );
    assert.equal(
      Number(
        (await metrics.filter({ hasText: '本月电费' }).locator('strong').innerText()).replace(
          /[^\d.]/g,
          '',
        ),
      ),
      monthKwh * 0.5,
    );
    assert.match(
      await metrics.filter({ hasText: '今日电费' }).locator('strong').innerText(),
      /1.5\s*元/,
    );
    assert.equal(await metrics.filter({ hasText: '当前总功率' }).count(), 0);
    assert.equal(await page.locator('.energy-device').count(), 5);
    assert.equal(await page.locator('.energy-device').filter({ hasText: '今日电费' }).count(), 5);
    const first = page.locator('.energy-device').filter({ hasText: '智能计量插座' });
    const readings = await first.locator('.energy-device-readings').innerText();
    for (const text of ['当前功率', '电压', '220', '电流', '0.5', '累计用电', '321'])
      assert.ok(readings.includes(text), text);
    const panel = await page.locator('.energy-devices').innerText();
    assert.ok(!panel.includes('保护阈值'));
    assert.ok(!panel.includes('无线开关电池'));
    await page.getByRole('button', { name: '自定义排序', exact: true }).click();
    await page.getByRole('button', { name: '下移 智能计量插座', exact: true }).click();
    await page.waitForFunction(() => window.__energyUiTest.orderWrites > 0);
    await page.waitForFunction(
      () => document.querySelector('.energy-device-heading b')?.textContent === '空调计量',
    );
    await page.getByRole('button', { name: '完成排序', exact: true }).click();
    await page.locator('.sidebar .nav-item').filter({ hasText: /^耗材/ }).first().click();
    await page.locator('.sidebar .nav-item').filter({ hasText: /^电量/ }).first().click();
    assert.equal(await page.locator('.energy-device-heading b').first().innerText(), '空调计量');
    const distribution = page.locator('.energy-distribution');
    assert.equal(await distribution.locator('.energy-distribution-row').count(), 5);
    assert.equal(await distribution.locator('.energy-donut-slice').count(), 2);
    assert.match(await distribution.locator('.energy-donut-center').innerText(), /3\s*度/);
    await distribution.getByRole('button', { name: '7 天', exact: true }).click();
    assert.match(await distribution.locator('.energy-donut-center').innerText(), /15\s*度/);
    await distribution.getByRole('button', { name: '30 天', exact: true }).click();
    assert.match(await distribution.locator('.energy-donut-center').innerText(), /16\s*度/);
    await distribution.getByRole('button', { name: '今天', exact: true }).click();
    const distributionRow = distribution
      .locator('.energy-distribution-row')
      .filter({ hasText: '智能计量插座' });
    await distributionRow.hover();
    assert.match(
      await distribution.locator('.energy-donut-center').innerText(),
      /智能计量插座\s*2\s*度\s*1\s*元/,
    );
    assert.equal(await page.locator('.energy-day-bar').count(), 8);
    assert.equal(await page.locator('.energy-day-bar.missing').count(), 1);
    assert.equal(await page.locator('.energy-day-bar.today').count(), 1);
    const missing = page.locator('.energy-day-bar.missing');
    await missing.click();
    assert.match(
      await page.locator('.energy-daily-head > div').nth(1).innerText(),
      /—\s*度\s*暂无记录/,
    );
    const zero = page.getByRole('button', { name: /，0度/ });
    assert.equal(await zero.count(), 1);
    await zero.focus();
    await zero.press('Enter');
    assert.match(await page.locator('.energy-daily-head > div').nth(1).innerText(), /0\s*度/);
    assert.ok(!(await page.locator('.energy-daily-panel').innerText()).includes('NaN'));
    await page
      .locator('.history-panel')
      .getByRole('heading', { name: '用电趋势', exact: true })
      .waitFor();
    assert.match(await page.locator('.energy-history-range').innerText(), /00:00.*23:59/);
    assert.deepEqual(
      await page.locator('.energy-history-panel .segmented-control button').allTextContents(),
      ['7 天', '30 天'],
    );
    await page.getByRole('combobox', { name: '用电趋势类型', exact: true }).click();
    assert.deepEqual(
      await page
        .getByRole('listbox', { name: '用电趋势类型', exact: true })
        .getByRole('option')
        .allTextContents(),
      ['用电趋势', '功率趋势'],
    );
    await page.getByRole('option', { name: '功率趋势', exact: true }).click();
    const powerPanel = page.locator('.history-panel');
    await powerPanel.getByRole('heading', { name: '功率趋势', exact: true }).waitFor();
    assert.equal(await powerPanel.getByRole('button', { name: '今天', exact: true }).count(), 0);
    assert.ok(await powerPanel.locator('svg.history-chart').count());
    await page.getByRole('combobox', { name: '用电趋势类型', exact: true }).click();
    await page.getByRole('option', { name: '用电趋势', exact: true }).click();
    const consumption = page.locator('.history-panel');
    await consumption.getByRole('heading', { name: '用电趋势', exact: true }).waitFor();
    await page.waitForFunction(() =>
      document.querySelector('.history-panel .history-select')?.textContent?.includes('度'),
    );
    assert.ok((await consumption.locator('svg.history-chart circle').count()) >= 5);
    assert.match(await consumption.locator('.history-select').innerText(), /度/);
    assert.ok(
      (await consumption.locator('svg.history-chart text').count()) >= 12,
      'Show intermediate date and Y axis labels',
    );
    await consumption.locator('svg.history-chart').focus();
    await consumption.locator('svg.history-chart').press('End');
    await page.getByRole('tooltip').waitFor();
    assert.match(await page.getByRole('tooltip').innerText(), /智能计量插座.*每日用电/s);
    assert.match(await page.getByRole('tooltip').innerText(), /电费/);
    const chartBounds = await consumption.locator('svg.history-chart').boundingBox();
    await page.mouse.move(
      chartBounds.x + chartBounds.width / 2,
      chartBounds.y + chartBounds.height / 2,
    );
    assert.equal(await page.getByRole('tooltip').count(), 1);
    await page.getByRole('combobox', { name: '选择历史属性', exact: true }).click();
    assert.equal(
      await page
        .getByRole('listbox', { name: '选择历史属性', exact: true })
        .getByRole('option')
        .count(),
      5,
    );
    await page.getByRole('option', { name: '热水器插座 · 每日用电', exact: true }).click();
    assert.match(await consumption.innerText(), /热水器插座暂无用电记录/);
    await page.getByRole('combobox', { name: '选择历史属性', exact: true }).click();
    await page.getByRole('option', { name: '空调计量 · 每日用电', exact: true }).click();
    assert.equal(await consumption.locator('svg.history-chart circle').count(), 2);
    const confirmedSummary = await metrics.locator('strong').allTextContents();
    const secondMeter = page.locator('.energy-device').filter({ hasText: '空调计量' });
    const confirmedSecondTotals = await secondMeter.locator('.energy-device-totals').innerText();
    const confirmedCurve = await consumption
      .locator('svg.history-chart polyline')
      .getAttribute('points');
    await page.evaluate(() => window.__energyUiTest.startDelayedRefresh());
    await page.waitForFunction(() => {
      const pending = window.__energyUiTest.pendingReads;
      return pending.energy === 1 && pending.history === 1;
    });
    assert.equal(await consumption.getAttribute('aria-busy'), 'true');
    assert.deepEqual(
      await metrics.locator('strong').allTextContents(),
      confirmedSummary,
      'Refresh keeps the confirmed summary visible',
    );
    assert.equal(
      await secondMeter.locator('.energy-device-totals').innerText(),
      confirmedSecondTotals,
      'Refresh keeps the per-device totals visible',
    );
    assert.equal(
      await consumption.locator('svg.history-chart polyline').getAttribute('points'),
      confirmedCurve,
      'Refresh keeps the selected device curve visible',
    );
    assert.equal(
      await consumption.locator('.history-loading').count(),
      0,
      'A background refresh must not replace the curve with a loading panel',
    );
    assert.equal(
      await page.getByRole('combobox', { name: '选择历史属性', exact: true }).innerText(),
      '空调计量 · 每日用电',
    );
    await page.getByRole('combobox', { name: '用电趋势类型', exact: true }).click();
    await page.getByRole('option', { name: '功率趋势', exact: true }).click();
    assert.equal(
      await consumption.locator('svg.history-chart').count(),
      1,
      'Pending power-history reads retain the existing power curve',
    );
    assert.equal(await consumption.locator('.history-loading').count(), 0);
    assert.deepEqual(await metrics.locator('strong').allTextContents(), confirmedSummary);
    await page.getByRole('combobox', { name: '用电趋势类型', exact: true }).click();
    await page.getByRole('option', { name: '用电趋势', exact: true }).click();
    assert.equal(
      await page.getByRole('combobox', { name: '选择历史属性', exact: true }).innerText(),
      '空调计量 · 每日用电',
    );
    await page.evaluate(() => window.__energyUiTest.releasePartialRefresh());
    await page.waitForFunction(
      () =>
        window.__energyUiTest.partialResponses > 0 &&
        document.querySelector('.history-panel')?.getAttribute('aria-busy') === 'false',
    );
    assert.deepEqual(
      await metrics.locator('strong').allTextContents(),
      confirmedSummary,
      'An omitted device in a partial response must not reduce confirmed totals',
    );
    assert.equal(
      await secondMeter.locator('.energy-device-totals').innerText(),
      confirmedSecondTotals,
      'An omitted meter keeps its confirmed daily consumption and cost',
    );
    assert.equal(
      await consumption.locator('svg.history-chart polyline').getAttribute('points'),
      confirmedCurve,
    );
    assert.equal(
      await page.getByRole('combobox', { name: '选择历史属性', exact: true }).innerText(),
      '空调计量 · 每日用电',
    );
    await page.screenshot({ path: path.join(screenshots, '电量-可切换用电趋势.png') });
    await page.getByRole('combobox', { name: '用电趋势类型', exact: true }).click();
    await page.getByRole('option', { name: '功率趋势', exact: true }).click();
    await page.waitForFunction(() =>
      document.querySelector('.history-panel .history-select')?.textContent?.includes('W'),
    );
    await first.locator('.energy-device-heading').click();
    await page.waitForSelector('.detail-drawer');
    const state = await page.evaluate(() => ({
      reads: window.__energyUiTest.reads,
      writes: window.__energyUiTest.writes,
      energyCalls: window.__energyUiTest.energyCalls,
    }));
    assert.ok(state.reads > 0);
    assert.equal(state.writes, 0);
    assert.ok(state.energyCalls.some((days) => days >= 31));
    await page.locator('.detail-drawer .drawer-header .icon-button').last().click();
    await page.locator('.energy-daily-panel').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(screenshots, '电量-每日用电集成.png') });
    const browserWindow = await application.browserWindow(page);
    await browserWindow.evaluate((window) => window.setSize(980, 760));
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1),
      false,
    );
    await page.getByRole('combobox', { name: '用电趋势类型', exact: true }).click();
    await page.getByRole('option', { name: '用电趋势', exact: true }).click();
    await consumption.locator('svg.history-chart').focus();
    await consumption.locator('svg.history-chart').press('End');
    const tooltipBounds = await page.getByRole('tooltip').boundingBox();
    assert.ok(
      tooltipBounds.x >= 0 && tooltipBounds.x + tooltipBounds.width <= 980,
      'Hover detail stays inside the narrow window',
    );
    await page.screenshot({ path: path.join(screenshots, '电量-980宽度悬停详情.png') });

    const navigate = async (name) => {
      await page
        .locator('.sidebar .nav-item')
        .filter({ hasText: new RegExp(`^${name}`) })
        .first()
        .click();
    };
    const select = async (name, option) => {
      await page.getByRole('combobox', { name, exact: true }).click();
      await page.getByRole('option', { name: option, exact: true }).click();
    };
    const saveTariff = async (mode) => {
      await page.getByRole('button', { name: '保存设置', exact: true }).click();
      await page.waitForFunction(
        async (expected) =>
          (await window.mihome.bootstrap()).settings.electricityTariff?.mode === expected,
        mode,
      );
      await navigate('电量');
      await page.waitForSelector('.energy-metrics');
    };
    const money = async (label) =>
      Number(
        (
          await page
            .locator('.energy-metrics .metric-card')
            .filter({ hasText: label })
            .locator('strong')
            .innerText()
        ).replace(/[^\d.]/g, ''),
      );
    await navigate('设置');
    await page.getByRole('combobox', { name: '计费方式', exact: true }).click();
    assert.deepEqual(
      await page
        .getByRole('listbox', { name: '计费方式', exact: true })
        .getByRole('option')
        .allTextContents(),
      ['单一电价', '分时电价', '阶梯电价', '阶梯 + 分时'],
    );
    await page.getByRole('option', { name: '分时电价', exact: true }).click();
    for (let i = 1; i <= 3; i++)
      await page.getByRole('spinbutton', { name: `时段 ${i} 电价`, exact: true }).fill('0.75');
    await saveTariff('time-of-use');
    assert.equal(await money('今日电费'), 2.25);
    assert.equal(await money('本月电费'), Number((monthKwh * 0.75).toFixed(2)));
    const planToday = page.locator('.energy-distribution');
    assert.match(await planToday.locator('.energy-donut-center').innerText(), /2.25\s*元/);
    assert.match(
      await page
        .locator('.page-intro p')
        .allTextContents()
        .then((rows) => rows.join(' ')),
      /只有日总量.*均价估算/,
    );
    await navigate('设置');
    assert.equal(
      await page.getByRole('combobox', { name: '计费方式', exact: true }).innerText(),
      '分时电价',
    );
    assert.equal(
      await page.getByRole('spinbutton', { name: '时段 2 电价', exact: true }).inputValue(),
      '0.75',
    );
    await select('计费方式', '阶梯电价');
    await page.getByRole('spinbutton', { name: '第 1 档累计用电上限', exact: true }).fill('1');
    await page.getByRole('spinbutton', { name: '第 2 档累计用电上限', exact: true }).fill('2');
    for (const [index, price] of [0.5, 0.6, 0.8].entries())
      await page
        .getByRole('spinbutton', { name: `第 ${index + 1} 档电价`, exact: true })
        .fill(String(price));
    await page.screenshot({ path: path.join(screenshots, '设置-阶梯电费.png') });
    await saveTariff('tiered');
    const tierBill = (kwh) =>
      Math.min(1, kwh) * 0.5 + Math.min(1, Math.max(0, kwh - 1)) * 0.6 + Math.max(0, kwh - 2) * 0.8;
    assert.equal(await money('本月电费'), Number(tierBill(monthKwh).toFixed(2)));
    assert.equal(
      await money('今日电费'),
      Number((tierBill(monthKwh) - tierBill(monthKwh - 3)).toFixed(2)),
    );
    await navigate('设置');
    await page.getByRole('spinbutton', { name: '此前未记录的用电量', exact: true }).fill('20');
    await saveTariff('tiered');
    assert.equal(await money('本月用电'), monthKwh, 'Opening usage never invents measured energy');
    assert.equal(await money('本月电费'), Number((monthKwh * 0.8).toFixed(2)));
    await navigate('设置');
    await page.getByRole('spinbutton', { name: '此前未记录的用电量', exact: true }).fill('0');
    await select('计费方式', '阶梯 + 分时');
    await page.getByRole('spinbutton', { name: '第 1 档累计用电上限', exact: true }).fill('1');
    await page.getByRole('spinbutton', { name: '第 2 档累计用电上限', exact: true }).fill('2');
    for (const [index, price] of [0, 0.1, 0.2].entries())
      await page
        .getByRole('spinbutton', { name: `第 ${index + 1} 档加价`, exact: true })
        .fill(String(price));
    const tariffToast = page.getByRole('button', { name: '关闭提示', exact: true });
    if (await tariffToast.count()) await tariffToast.click();
    await page.getByRole('combobox', { name: '计费方式', exact: true }).focus();
    await page.screenshot({ path: path.join(screenshots, '设置-阶梯加分时电费.png') });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1),
      false,
    );
    await saveTariff('tiered-time-of-use');
    const surcharge = (kwh) => Math.min(1, Math.max(0, kwh - 1)) * 0.1 + Math.max(0, kwh - 2) * 0.2;
    assert.equal(
      await money('本月电费'),
      Number((monthKwh * 0.75 + surcharge(monthKwh)).toFixed(2)),
    );
    assert.equal(
      await money('今日电费'),
      Number((3 * 0.75 + surcharge(monthKwh) - surcharge(monthKwh - 3)).toFixed(2)),
    );
    await page.screenshot({ path: path.join(screenshots, '电量-组合计费汇总.png') });
    await navigate('设置');
    await select('计费方式', '单一电价');
    await saveTariff('flat');
    assert.equal(await money('今日电费'), 1.5);
    assert.deepEqual(errors, []);
    return {
      energyUi: true,
      readOnly: true,
      meteringDevices: 5,
      dailyBars: 8,
      distinctMissingAndZero: true,
      cloudLocalDedup: true,
      powerCurveRetained: true,
      defaultEnergyTrend: true,
      customOrderPersists: true,
      allMetersSelectable: true,
      consumptionCostDistribution: true,
      pendingRefreshKeepsCharts: true,
      partialRefreshKeepsConfirmedMeters: true,
      tariffModesPersist: true,
      householdTierCostAllocation: true,
      timeOfUseDailyEstimate: true,
    };
  } finally {
    await application.evaluate(
      ({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.destroy(),
      windowId,
    );
  }
}
