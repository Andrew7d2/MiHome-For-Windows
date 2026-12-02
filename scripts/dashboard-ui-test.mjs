import assert from 'node:assert/strict';
import path from 'node:path';

export async function testDashboardUi(application, rendererUrl, initial, screenshots) {
  const opened = application.waitForEvent('window');
  const windowId = await application.evaluate(async ({ BrowserWindow }) => {
    const window = new BrowserWindow({
      width: 1420,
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
    await page.addInitScript(
      ({ snapshot, storageKey, epoch }) => {
        const now = epoch;
        const prop = (name, value, key = '2.1', extra = {}) => ({
          key,
          siid: Number(key.split('.')[0]),
          piid: Number(key.split('.')[1]),
          name,
          description: name,
          value,
          access: ['read', 'write'],
          format: 'bool',
          status: 'ok',
          updatedAt: now,
          ...extra,
        });
        const device = (did, name, kind, roomName, properties, extra = {}) => ({
          did,
          name,
          kind,
          roomName,
          properties,
          actions: [],
          online: true,
          specLoaded: true,
          model: kind === 'sensor' ? 'lumi.sensor_ht.agl01' : `fixture.${kind}.dashboard`,
          homeId: 'dashboard-a',
          ...extra,
        });
        const temperatureSensor = (did, name, room, temperature, humidity, extra = {}) =>
          device(
            did,
            name,
            'sensor',
            room,
            [
              prop('temperature', temperature, '2.1', { unit: 'celsius', format: 'float' }),
              prop('relative-humidity', humidity, '2.2', { unit: 'percentage', format: 'float' }),
            ],
            extra,
          );
        const homeDevices = {
          'dashboard-a': [
            device('active-light', '卧室主灯', 'light', '卧室', [prop('on', true)]),
            temperatureSensor('sensor-b', '阳台温湿度传感器', '阳台', 26.8, 62),
            device('unknown-light', '状态待确认灯', 'light', '卧室', [
              prop('on', undefined, '2.1', { status: 'unavailable' }),
            ]),
            device('offline-light', '离线灯', 'light', '卧室', [prop('on', true)], {
              online: false,
            }),
            temperatureSensor('sensor-a', '卧室温湿度传感器', '卧室', 23.1, 41),
            device('active-climate', '卧室空调', 'climate', '卧室', [prop('on', true)]),
            device('idle-washer', '待机洗衣机', 'washer', '阳台', [prop('on', true)]),
            device('idle-climate', '待机空调', 'climate', '阳台', [prop('on', false)]),
            device(
              'purifier',
              '米家空气净化器5',
              'purifier',
              '阳台',
              [
                prop('on', true),
                prop('pm2.5-density', 18, '3.1', { format: 'uint16', access: ['read'] }),
                prop('pm10-density', 1, '3.2', { format: 'uint8', access: ['read'] }),
                prop('filter-life-level', 8, '4.1', {
                  format: 'uint8',
                  unit: 'percentage',
                  access: ['read'],
                }),
              ],
              { model: 'xiaomi.airp.mp5' },
            ),
            device('active-curtain', '卧室窗帘', 'curtain', '卧室', [
              prop('motor-status', 1, '2.1', {
                format: 'uint8',
                values: [
                  { value: 0, description: '停止' },
                  { value: 1, description: '打开中' },
                ],
              }),
            ]),
          ],
          'dashboard-b': [
            temperatureSensor('sensor-c', '第二家庭温湿度传感器', '客厅', 20.4, 53, {
              homeId: 'dashboard-b',
            }),
          ],
        };
        const current = structuredClone(snapshot);
        current.mode = 'live';
        current.account = { id: 'fixture-dashboard-8001', name: '小米昵称验证' };
        current.homes = [
          {
            id: 'dashboard-a',
            name: '第一家庭',
            rooms: [
              { id: 'room-a', name: '卧室' },
              { id: 'room-b', name: '阳台' },
            ],
          },
          { id: 'dashboard-b', name: '第二家庭', rooms: [{ id: 'room-c', name: '客厅' }] },
        ];
        current.homeId = 'dashboard-a';
        current.devices = homeDevices[current.homeId];
        current.scenes = [];
        current.notices = [
          {
            id: 'fixture-app-notice',
            title: '应用提醒',
            body: '测试本机未读',
            level: 'info',
            at: now,
          },
        ];
        current.settings.environmentSources = {};
        current.settings.roomOrders = {};
        current.settings.statusOrders = {};
        current.settings.deviceOrders = {};
        current.settings.controlOrders = {};
        current.settings.favoriteIds = [];
        current.settings.refreshSeconds = 3600;
        current.settings.trayShortcut = '';
        try {
          const saved = localStorage.getItem(storageKey);
          if (saved) current.settings = JSON.parse(saved);
        } catch {}
        const listeners = new Set();
        const emit = () => {
          current.lastSync = Date.now();
          listeners.forEach((listener) => listener(structuredClone(current)));
          return structuredClone(current);
        };
        const state = (window.__dashboardUiTest = {
          writes: 0,
          failWrite: true,
          reads: 0,
          saves: [],
          messageMode: 'normal',
          messageCalls: [],
          pendingMessages: [],
          phoneRead: false,
          current: () => structuredClone(current),
          setRefreshing(stale) {
            for (const device of current.devices)
              for (const property of device.properties)
                if (property.status === (stale ? 'ok' : 'stale'))
                  property.status = stale ? 'stale' : 'ok';
            emit();
          },
          setRunning(mode) {
            const main = homeDevices['dashboard-a'].find((device) => device.did === 'active-light')
              .properties[0];
            const unknown = homeDevices['dashboard-a'].find(
              (device) => device.did === 'unknown-light',
            ).properties[0];
            main.value = false;
            if (mode === 'replacement') {
              unknown.value = true;
              unknown.status = 'ok';
            }
            emit();
          },
          selectedTemperatureUnavailable() {
            homeDevices['dashboard-a'].find(
              (device) => device.did === 'sensor-b',
            ).properties[0].status = 'unavailable';
            emit();
          },
          restoreTemperature() {
            homeDevices['dashboard-a'].find(
              (device) => device.did === 'sensor-b',
            ).properties[0].status = 'ok';
            emit();
          },
          resolveOldMessages() {
            for (const resolve of state.pendingMessages.splice(0))
              resolve([
                {
                  id: 'late-a',
                  homeId: 'dashboard-a',
                  title: '旧家庭迟到通知',
                  body: '此通知不应出现在第二家庭',
                  at: Date.now(),
                  category: '设备提醒',
                  level: 'info',
                  read: false,
                },
              ]);
          },
        });
        const messages = (homeId) => [
          {
            id: `message-${homeId}`,
            homeId,
            title: homeId === 'dashboard-a' ? '第一家庭设备提醒' : '第二家庭设备提醒',
            body: '当前家庭的云端提醒',
            at: now,
            category: '设备提醒',
            level: 'warning',
            read: state.phoneRead,
            deviceId: homeId === 'dashboard-a' ? 'active-light' : 'sensor-c',
          },
          {
            id: 'wrong-home',
            homeId: 'unrelated-home',
            title: '其他家庭不应出现',
            body: '跨家庭数据',
            at: now,
            category: '设备提醒',
            level: 'info',
          },
        ];
        window.mihome = {
          bootstrap: async () => structuredClone(current),
          onSnapshot: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
          refresh: async () => emit(),
          selectHome: async (id) => {
            current.homeId = id;
            current.devices = homeDevices[id];
            return emit();
          },
          saveSettings: async (settings) => {
            state.saves.push(structuredClone(settings));
            current.settings = structuredClone(settings);
            localStorage.setItem(storageKey, JSON.stringify(current.settings));
            return emit();
          },
          getDevice: async (did) => {
            state.reads++;
            return structuredClone(current.devices.find((device) => device.did === did));
          },
          setProperty: async (request) => {
            state.writes++;
            await new Promise((resolve) => setTimeout(resolve, 150));
            if (state.failWrite) throw new Error('快捷开关测试失败');
            const device = current.devices.find((d) => d.did === request.did);
            device.properties.find(
              (p) => p.siid === request.siid && p.piid === request.piid,
            ).value = request.value;
            emit();
            return structuredClone(device);
          },
          history: async () => [],
          energyHistory: async () => [],
          messages: async () => {
            const homeId = current.homeId;
            state.messageCalls.push(homeId);
            if (state.messageMode === 'error') throw new Error('测试通知服务暂不可用');
            if (state.messageMode === 'delay' && homeId === 'dashboard-a')
              return new Promise((resolve) => state.pendingMessages.push(resolve));
            return messages(homeId);
          },
          backup: async () => false,
          restore: async () => null,
          minimize() {},
          close() {},
          showMain() {},
        };
      },
      { snapshot: initial, storageKey: `mihome-dashboard-ui-${Date.now()}`, epoch: Date.now() },
    );
    const navigate = async (name) => {
      if (name === '消息') {
        await page.getByRole('button', { name: '查看消息', exact: true }).click();
        await page.locator('.messages-drawer').waitFor();
        return;
      }
      await page
        .locator('.sidebar .nav-item')
        .filter({ hasText: new RegExp('^' + name) })
        .first()
        .click();
    };
    const select = async (label, option) => {
      await page.getByRole('combobox', { name: label, exact: true }).click();
      await page.getByRole('option', { name: option }).click();
    };
    const closeRunning = () => page.getByRole('button', { name: '关闭运行设备' }).click();
    await page.goto(rendererUrl);
    await page.waitForSelector('.hero-bottom .stat-chip');
    assert.match(await page.locator('.account-button').innerText(), /小米昵称验证/);
    assert.match(await page.locator('.account-button').innerText(), /fixture-dashboard-8001/);
    await page.locator('.account-button').click();
    await page.getByRole('heading', { name: '账号与连接', exact: true }).waitFor();
    assert.match(await page.locator('.account-page').innerText(), /fixture-dashboard-8001/);
    await navigate('设置');
    assert.equal(await page.getByRole('heading', { name: '账号与连接', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: '断开连接', exact: true }).count(), 0);
    await select('顶部温度来源', /阳台温湿度传感器/);
    await select('顶部湿度来源', /阳台温湿度传感器/);
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await page.waitForFunction(() =>
      document.querySelector('.environment-pill')?.textContent?.includes('26.8'),
    );
    assert.match(await page.locator('.environment-pill').innerText(), /62%/);
    const scope = JSON.stringify(['fixture-dashboard-8001', 'dashboard-a']);
    const saved = await page.evaluate(
      (scope) => window.__dashboardUiTest.current().settings.environmentSources[scope],
      scope,
    );
    assert.deepEqual(saved, {
      temperature: JSON.stringify(['sensor-b', '2.1']),
      humidity: JSON.stringify(['sensor-b', '2.2']),
    });
    await page.reload();
    await page.waitForFunction(() =>
      document.querySelector('.environment-pill')?.textContent?.includes('26.8'),
    );
    assert.match(await page.locator('.environment-pill').innerText(), /62%/);
    await page.evaluate(() => window.__dashboardUiTest.selectedTemperatureUnavailable());
    await page.waitForFunction(() =>
      document.querySelector('.environment-pill')?.textContent?.includes('温度暂无数据'),
    );
    assert.ok(!(await page.locator('.environment-pill').innerText()).includes('23.1'));
    await page.evaluate(() => window.__dashboardUiTest.restoreTemperature());

    await navigate('首页');
    const lightChip = page.locator('.home-status-tile.status-light');
    assert.match(await lightChip.innerText(), /1 盏开启/);
    assert.ok((await page.locator('.home-status-tile').count()) >= 6);
    const positions = () =>
      page.locator('.home-status-tile').evaluateAll((elements) =>
        elements.map((element) => {
          const bounds = element.getBoundingClientRect();
          return [
            element.className,
            Math.round(bounds.x),
            Math.round(bounds.y),
            Math.round(bounds.width),
            Math.round(bounds.height),
          ];
        }),
      );
    const beforeRefresh = await positions();
    for (let cycle = 0; cycle < 3; cycle++) {
      await page.evaluate(() => window.__dashboardUiTest.setRefreshing(true));
      await page.evaluate(() => new Promise(requestAnimationFrame));
      assert.ok(!(await lightChip.innerText()).includes('上次'));
      assert.deepEqual(await positions(), beforeRefresh, 'Cached refresh must not move cards');
      await page.evaluate(() => window.__dashboardUiTest.setRefreshing(false));
      await page.waitForFunction(
        () => !document.querySelector('.status-light')?.textContent?.includes('上次状态'),
      );
      assert.deepEqual(await positions(), beforeRefresh, 'Fresh readback must not move cards');
    }
    await lightChip.click();
    await page.locator('aside.running-devices').waitFor();
    assert.equal(await page.locator('.modal-backdrop').count(), 0);
    assert.equal(await page.locator('.running-devices .drawer-device-row').count(), 3);
    await page.waitForFunction(() => {
      const drawer = document.querySelector('.running-devices')?.getBoundingClientRect();
      return drawer && drawer.width >= 300 && drawer.right <= innerWidth + 1;
    });
    const power = page.getByRole('switch', { name: '卧室主灯电源', exact: true });
    assert.equal(await power.getAttribute('aria-checked'), 'true');
    assert.equal(
      await page.getByRole('switch', { name: '离线灯电源', exact: true }).isDisabled(),
      true,
    );
    assert.equal(
      await page.getByRole('switch', { name: '状态待确认灯电源', exact: true }).isDisabled(),
      true,
    );
    await power.click();
    await page.getByRole('alert').filter({ hasText: '快捷开关测试失败' }).waitFor();
    assert.equal(await power.getAttribute('aria-checked'), 'true');
    assert.equal(await page.locator('.device-controls').count(), 0);
    await page.evaluate(() => (window.__dashboardUiTest.failWrite = false));
    await power.click();
    await page.waitForFunction(
      () =>
        document.querySelector('[aria-label="卧室主灯电源"]').getAttribute('aria-checked') ===
        'false',
    );
    assert.equal(await page.locator('.running-devices').count(), 1);
    assert.equal(await page.locator('.device-controls').count(), 0);
    await page.screenshot({ path: path.join(screenshots, '首页-分类右侧菜单.png') });
    await page.evaluate(() => window.__dashboardUiTest.setRunning('none'));
    await page.waitForFunction(() => !document.querySelector('.status-light'));
    await page.evaluate(() => window.__dashboardUiTest.setRunning('replacement'));
    await page.waitForFunction(() =>
      document.querySelector('.status-light')?.textContent?.includes('1 盏开启'),
    );
    assert.match(
      await page.locator('.running-devices .drawer-device-row').first().innerText(),
      /状态待确认灯/,
    );
    await closeRunning();
    assert.equal(
      await page.locator('.status-washer').count(),
      0,
      'Standby washer has no running tile',
    );
    for (const [key, expected] of [
      ['climate', '卧室空调'],
      ['curtain', '卧室窗帘'],
      ['online', '阳台温湿度传感器'],
    ]) {
      await page.locator('.home-status-tile.status-' + key).click();
      await page.locator('aside.running-devices').waitFor();
      assert.match(await page.locator('.running-devices').innerText(), new RegExp(expected));
      if (key === 'online')
        assert.ok(!(await page.locator('.running-devices').innerText()).includes('离线灯'));
      await closeRunning();
    }

    await application.evaluate(
      ({ BrowserWindow }, id) => BrowserWindow.fromId(id).setSize(800, 900),
      windowId,
    );
    await page.getByRole('button', { name: '展开全部', exact: true }).waitFor();
    await page.waitForFunction(
      () =>
        innerWidth <= 800 &&
        getComputedStyle(document.querySelector('.home-status-grid')).gridTemplateColumns.split(' ')
          .length < 5,
    );
    const rows = () =>
      page
        .locator('.home-status-tile')
        .evaluateAll(
          (elements) =>
            new Set(elements.map((element) => Math.round(element.getBoundingClientRect().top)))
              .size,
        );
    assert.equal(await rows(), 2);
    await page.getByRole('button', { name: '展开全部', exact: true }).click();
    assert.ok((await rows()) > 2);
    assert.match(await page.locator('[class~="status-pm2.5"]').innerText(), /18/);
    assert.match(await page.locator('.status-dust').innerText(), /1/);
    await page.getByRole('button', { name: '调整卡片顺序', exact: true }).click();
    await page.getByRole('button', { name: '上移 卡片 湿度', exact: true }).click();
    await page.waitForFunction(() =>
      document
        .querySelector('.home-status-grid .home-status-tile')
        ?.classList.contains('status-humidity'),
    );
    await page.getByRole('button', { name: '完成卡片排序', exact: true }).click();
    await page.reload();
    await page.waitForSelector('.status-humidity');
    assert.equal(await rows(), 2);
    assert.ok(
      await page
        .locator('.home-status-tile')
        .first()
        .evaluate((element) => element.classList.contains('status-humidity')),
    );
    await page.getByRole('button', { name: '展开全部', exact: true }).click();
    assert.equal(await page.locator('.status-consumables').count(), 0);
    await navigate('耗材');
    await page.getByRole('heading', { name: '耗材寿命', exact: true }).waitFor();
    assert.equal(await page.locator('.running-devices').count(), 0);
    await application.evaluate(
      ({ BrowserWindow }, id) => BrowserWindow.fromId(id).setSize(1280, 900),
      windowId,
    );
    await navigate('房间');
    await page.getByRole('button', { name: '调整房间顺序', exact: true }).click();
    await page.getByRole('button', { name: '上移 房间 阳台', exact: true }).click();
    await page.waitForFunction(
      () => document.querySelector('.full-room-grid .room-name')?.textContent === '阳台',
    );
    await page.getByRole('button', { name: '完成房间排序', exact: true }).click();
    await page.reload();
    await navigate('房间');
    assert.equal(await page.locator('.full-room-grid .room-name').first().innerText(), '阳台');
    await page
      .locator('.room-card')
      .filter({ has: page.locator('.room-name', { hasText: /^卧室$/ }) })
      .locator('.room-card-main')
      .click();
    await page.evaluate(() => (window.__dashboardUiTest.failWrite = false));
    const roomPower = page.getByRole('switch', { name: '卧室主灯电源', exact: true });
    await roomPower.click();
    await page.waitForFunction(
      () =>
        document.querySelector('[aria-label="卧室主灯电源"]').getAttribute('aria-checked') ===
        'false',
    );
    assert.equal(await page.locator('.device-controls').count(), 0);
    await page.locator('.room-order-toggle').click();
    await page.getByRole('button', { name: '上移 状态待确认灯', exact: true }).click();
    await page.waitForFunction(
      () =>
        document.querySelector('.drawer-room-list .drawer-device-row b')?.textContent ===
        '状态待确认灯',
    );
    const order = await page.evaluate(
      (scope) => window.__dashboardUiTest.current().settings.deviceOrders[scope],
      scope,
    );
    assert.equal(order[0], 'unknown-light');
    assert.equal(order[1], 'sensor-b', 'Reordering a room must preserve the other room slot');
    assert.equal(order[2], 'active-light');
    await page.getByRole('button', { name: '关闭详情', exact: true }).click();
    await page.reload();
    await navigate('房间');
    await page
      .locator('.room-card')
      .filter({ has: page.locator('.room-name', { hasText: /^卧室$/ }) })
      .locator('.room-card-main')
      .click();
    assert.equal(
      await page.locator('.drawer-room-list .drawer-device-row b').first().innerText(),
      '状态待确认灯',
    );
    await page.getByRole('button', { name: '关闭详情', exact: true }).click();

    await navigate('消息');
    await page.getByRole('heading', { name: '米家通知', exact: true }).waitFor();
    await page.waitForFunction(() =>
      document.querySelector('.cloud-messages')?.textContent?.includes('第一家庭设备提醒'),
    );
    assert.ok(!(await page.locator('.cloud-messages').innerText()).includes('其他家庭不应出现'));
    assert.equal(await page.locator('.topbar-actions .notification-button i').count(), 1);
    await page.evaluate(() => {
      window.__dashboardUiTest.phoneRead = true;
      window.dispatchEvent(new Event('focus'));
    });
    await page.waitForFunction(
      () => !document.querySelector('.topbar-actions .notification-button i'),
    );
    assert.equal(await page.locator('.topbar-actions .notification-button i').count(), 0);
    assert.equal(
      await page.getByRole('button', { name: '全部已读', exact: true }).isDisabled(),
      false,
      'Local activity can remain unread without a cloud notification badge',
    );
    await page.getByRole('button', { name: '全部已读', exact: true }).click();
    await page.waitForFunction(
      () => !document.querySelector('.topbar-actions .notification-button i'),
    );
    assert.equal(await page.locator('.topbar-actions .notification-button i').count(), 0);
    assert.equal(
      await page.getByRole('button', { name: '全部已读', exact: true }).isDisabled(),
      true,
    );
    await page.getByRole('button', { name: '刷新通知', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('.cloud-messages .spinning'));
    assert.equal(await page.locator('.topbar-actions .notification-button i').count(), 0);
    await page.reload();
    await page.waitForSelector('.hero-bottom');
    await navigate('消息');
    await page.waitForFunction(() =>
      document.querySelector('.cloud-messages')?.textContent?.includes('第一家庭设备提醒'),
    );
    assert.equal(
      await page.locator('.topbar-actions .notification-button i').count(),
      0,
      'Read state survives renderer restart',
    );
    await page.screenshot({ path: path.join(screenshots, '消息-全部已读.png') });

    await page.evaluate(() => {
      window.__dashboardUiTest.messageMode = 'error';
    });
    await page.getByRole('button', { name: '刷新通知', exact: true }).click();
    await page.locator('.cloud-messages [role="alert"]').waitFor();
    assert.match(
      await page.locator('.cloud-messages [role="alert"]').innerText(),
      /测试通知服务暂不可用/,
    );
    await page.evaluate(() => {
      window.__dashboardUiTest.messageMode = 'delay';
    });
    await page.getByRole('button', { name: '刷新通知', exact: true }).click();
    await page.waitForFunction(() => window.__dashboardUiTest.pendingMessages.length === 1);
    await select('选择家庭', '第二家庭');
    await navigate('消息');
    await page.waitForFunction(() =>
      document.querySelector('.cloud-messages')?.textContent?.includes('第二家庭设备提醒'),
    );
    await page.evaluate(() => window.__dashboardUiTest.resolveOldMessages());
    await page.waitForTimeout(80);
    const secondHomeMessages = await page.locator('.cloud-messages').innerText();
    assert.ok(!secondHomeMessages.includes('旧家庭迟到通知'));
    assert.ok(!secondHomeMessages.includes('第一家庭设备提醒'));
    assert.ok(!secondHomeMessages.includes('其他家庭不应出现'));
    assert.match(await page.locator('.environment-pill').innerText(), /20.4/);
    await navigate('设置');
    assert.match(
      await page.getByRole('combobox', { name: '顶部温度来源', exact: true }).innerText(),
      /自动选择/,
    );
    const homeBSettings = await page.evaluate(
      () => window.__dashboardUiTest.current().settings.environmentSources,
    );
    assert.equal(
      homeBSettings[JSON.stringify(['fixture-dashboard-8001', 'dashboard-b'])],
      undefined,
    );
    await select('选择家庭', '第一家庭');
    await page.waitForFunction(() =>
      document.querySelector('.environment-pill')?.textContent?.includes('26.8'),
    );
    await navigate('首页');
    await page.screenshot({ path: path.join(screenshots, '首页-账号与实时运行设备.png') });
    const state = await page.evaluate(() => ({
      writes: window.__dashboardUiTest.writes,
      messages: window.__dashboardUiTest.messageCalls.length,
    }));
    assert.equal(state.writes, 0);
    assert.ok(state.messages > 1);
    assert.deepEqual(errors, []);
    return {
      dashboardUi: true,
      accountSubpage: true,
      roomOrderingPersisted: true,
      runningGroups: 4,
      liveRunningUpdates: true,
      refreshCardPositionsStable: true,
      phoneReadClearsBadge: true,
      headerSourcesPersisted: true,
      sourceHomeScoped: true,
      cloudMessagesHomeScoped: true,
      delayedMessageIgnored: true,
      messageErrorsVisible: true,
      deviceWrites: 0,
    };
  } catch (error) {
    await page.screenshot({
      path: path.join(screenshots, 'dashboard-failure.png'),
      fullPage: true,
    });
    console.error(
      JSON.stringify({
        options: await page.getByRole('option').allTextContents(),
        source: await page
          .locator('.environment-source-settings')
          .innerText()
          .catch(() => ''),
      }),
    );
    throw error;
  } finally {
    await application.evaluate(
      ({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.destroy(),
      windowId,
    );
  }
}
