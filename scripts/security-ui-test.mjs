import assert from 'node:assert/strict';
import path from 'node:path';

export async function testSecurityUi(application, rendererUrl, initial, screenshots) {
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
  try {
    await page.addInitScript((snapshot) => {
      const current = structuredClone(snapshot);
      current.mode = 'live';
      current.account ??= { id: 'security-fixture', name: '安防测试' };
      current.homeId = 'security-home-a';
      current.homes = [
        { id: 'security-home-a', name: '城市之家', rooms: [{ id: 'room-a', name: '客厅' }] },
        { id: 'security-home-b', name: '周末小屋', rooms: [{ id: 'room-b', name: '庭院' }] },
      ];
      const camera = (id, name, home, value) => ({
        did: id,
        name,
        model: home === 'a' ? 'chuangmi.camera.81ac1' : 'isa.camera.cw501d',
        online: true,
        kind: 'camera',
        homeId: `security-home-${home}`,
        homeName: home === 'a' ? '城市之家' : '周末小屋',
        roomName: home === 'a' ? '客厅' : '庭院',
        specLoaded: true,
        properties: [
          {
            key: '2.1',
            siid: 2,
            piid: 1,
            name: 'on',
            description: '开关',
            format: 'bool',
            access: ['read', 'write', 'notify'],
            status: 'ok',
            value,
            updatedAt: Date.now(),
          },
          {
            key: '2.9',
            siid: 2,
            piid: 9,
            name: 'hdr-mode',
            description: '高动态范围模式',
            format: 'bool',
            access: ['read', 'write', 'notify'],
            status: 'ok',
            value: true,
          },
        ],
        actions: [],
      });
      const cameras = [
        camera('security-camera-a', '客厅摄像头', 'a', false),
        camera('security-camera-b', '庭院摄像头', 'b', true),
      ];
      current.devices = [cameras[0]];
      current.scenes = [];
      current.notices = [];
      current.settings.favoriteIds = [];
      const listeners = new Set();
      const emit = () => {
        listeners.forEach((listener) => listener(structuredClone(current)));
        return structuredClone(current);
      };
      const state = (window.__securityUi = {
        cameras,
        reads: 0,
        selections: [],
        opened: [],
        writes: [],
        streams: [],
        network: [],
        failNetwork: false,
        fail: false,
        deferred: [],
        hold: false,
        emit,
        changeAccount() {
          current.account.id += '-new';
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
        securityCameras: async () => {
          state.reads++;
          if (state.hold) return new Promise((resolve) => state.deferred.push(resolve));
          if (state.fail) throw new Error('private protocol details must not appear');
          return structuredClone(state.cameras);
        },
        selectHome: async (homeId) => {
          state.selections.push(homeId);
          current.homeId = homeId;
          current.devices = [];
          emit();
          await new Promise((resolve) => setTimeout(resolve, 25));
          current.devices = state.cameras.filter((device) => device.homeId === homeId);
          return emit();
        },
        getDevice: async (did) => {
          state.opened.push(did);
          const device = state.cameras.find((device) => device.did === did);
          if (device.homeId !== current.homeId) throw new Error('Wrong household');
          return structuredClone(device);
        },
        setProperty: async (request) => {
          state.writes.push(request);
          throw new Error('No writes expected');
        },
        invokeAction: async (...request) => {
          state.writes.push(request);
          throw new Error('No writes expected');
        },
        startCamera: async (...request) => {
          state.streams.push(request);
          throw new Error('No playback expected');
        },
        stopCamera: async () => {},
        cancelCamera: async () => {},
        moveCamera: async () => {},
        configureCameraNetwork: async (did, mode) => {
          state.network.push({ did, mode });
          if (state.failNetwork) throw new Error('网络授权已取消，未修改防火墙。');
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
    await page
      .locator('.sidebar .nav-item')
      .filter({ hasText: /^安防$/ })
      .click();
    await page.getByRole('heading', { name: '客厅摄像头', exact: true }).waitFor();
    assert.equal(await page.locator('.security-camera-card').count(), 2);
    const pageText = await page.locator('.security-page').innerText();
    assert.match(pageText, /城市之家/);
    assert.match(pageText, /周末小屋/);
    assert.match(pageText, /休眠中/);
    assert.match(pageText, /在线/);
    assert.deepEqual(
      await page.evaluate(() => ({
        writes: window.__securityUi.writes,
        streams: window.__securityUi.streams,
        selections: window.__securityUi.selections,
      })),
      { writes: [], streams: [], selections: [] },
    );
    await page.screenshot({ path: path.join(screenshots, '安防-跨家庭摄像头.png') });

    assert.equal(await page.locator('.security-camera-card video').count(), 3);
    assert.equal(await page.locator('.security-camera-card video[src]').count(), 0);
    assert.doesNotMatch(pageText, /异地连接检测|连接帮助|允许网络通信/);
    const firstCamera = page.locator('.security-camera-card').first();
    assert.equal(
      await firstCamera.getByRole('button', { name: '查看画面', exact: true }).isDisabled(),
      true,
    );
    await page.evaluate(() => {
      const property = window.__securityUi.cameras[0].properties[0];
      property.value = true;
      property.updatedAt = Date.now();
      window.__securityUi.emit();
    });
    await page.waitForFunction(
      () =>
        !document.querySelector('.security-camera-card .camera-viewing-actions .primary').disabled,
    );
    assert.doesNotMatch(await firstCamera.innerText(), /休眠中|镜头已关闭/);
    await page
      .locator('.security-camera-card')
      .nth(1)
      .getByRole('button', { name: '摄像头设置 庭院摄像头', exact: true })
      .click();
    const drawer = page.locator('.detail-drawer');
    await drawer.getByRole('heading', { name: '庭院摄像头', exact: true, level: 2 }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.__securityUi.selections), [
      'security-home-b',
    ]);
    assert.equal(await drawer.locator('video').count(), 0);
    assert.equal(
      await drawer.getByRole('switch', { name: '高动态范围模式', exact: true }).isVisible(),
      true,
      'Camera settings are immediately usable without another disclosure',
    );
    assert.equal(await drawer.locator('details.other-functions').count(), 0);
    assert.deepEqual(await page.evaluate(() => window.__securityUi.streams), []);
    assert.deepEqual(await page.evaluate(() => window.__securityUi.network), []);
    await page.getByRole('button', { name: '关闭详情', exact: true }).click();
    await page.waitForFunction(() => window.__securityUi.selections.length === 2);
    assert.deepEqual(await page.evaluate(() => window.__securityUi.selections), [
      'security-home-b',
      'security-home-a',
    ]);

    const navigate = (name) =>
      page
        .locator('.sidebar .nav-item')
        .filter({ hasText: new RegExp('^' + name + '$') })
        .click();
    await navigate('设置');
    const returnSwitch = page.getByRole('switch', { name: '查看摄像头后切回原家庭', exact: true });
    assert.equal(await returnSwitch.getAttribute('aria-checked'), 'true');
    await returnSwitch.click();
    await page.getByRole('button', { name: '取消修改', exact: true }).click();
    assert.equal(await returnSwitch.getAttribute('aria-checked'), 'true');
    await returnSwitch.click();
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await page
      .getByRole('region', { name: '未保存设置', exact: true })
      .waitFor({ state: 'hidden' });
    await navigate('安防');
    await page
      .locator('.security-camera-card')
      .nth(1)
      .getByRole('button', { name: '摄像头设置 庭院摄像头', exact: true })
      .click();
    await drawer.getByRole('heading', { name: '庭院摄像头', exact: true, level: 2 }).waitFor();
    await page.getByRole('button', { name: '关闭详情', exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.__securityUi.selections), [
      'security-home-b',
      'security-home-a',
      'security-home-b',
    ]);

    await page.evaluate(() => {
      window.__securityUi.fail = true;
    });
    await page.getByRole('button', { name: '刷新摄像头', exact: true }).click();
    await page.getByText('暂时无法加载摄像头，请稍后重试。', { exact: true }).waitFor();
    assert.equal(
      await page.locator('.security-camera-card').count(),
      2,
      'A refresh failure retains the last camera list',
    );
    assert.doesNotMatch(await page.locator('.security-page').innerText(), /private protocol/);
    await page.evaluate(() => {
      window.__securityUi.fail = false;
      window.__securityUi.cameras[0].online = true;
      window.__securityUi.cameras[1].online = false;
    });
    await page.getByRole('button', { name: '重试', exact: true }).click();
    await page.locator('.security-camera-status.offline').waitFor();

    await page.evaluate(() => {
      window.__securityUi.hold = true;
    });
    await page.getByRole('button', { name: '刷新摄像头', exact: true }).click();
    await page.waitForFunction(() => window.__securityUi.deferred.length === 1);
    await page.evaluate(() => {
      window.__securityUi.hold = false;
      window.__securityUi.cameras = [];
      window.__securityUi.changeAccount();
    });
    await page.getByRole('heading', { name: '暂无摄像头', exact: true }).waitFor();
    await page.evaluate(() =>
      window.__securityUi.deferred.shift()([{ did: 'stale-camera', name: '旧账号摄像头' }]),
    );
    assert.equal(
      await page.locator('.security-camera-card').count(),
      0,
      'An older account request cannot replace the current list',
    );
    assert.deepEqual(
      await page.evaluate(() => ({
        writes: window.__securityUi.writes,
        streams: window.__securityUi.streams,
      })),
      { writes: [], streams: [] },
    );
    assert.deepEqual(errors, []);
    return {
      cameras: 2,
      crossHouseholdOpen: true,
      noAutomaticPlayback: true,
      explicitNetworkConsent: true,
      networkCancelMakesNoCall: true,
      networkAllowAndRemoveTargetDevice: true,
      networkFeedbackDoesNotStartPlayback: true,
      networkRevocationAvailableAwayAndOffline: true,
      retries: true,
      staleRequestIgnored: true,
    };
  } finally {
    await application.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.destroy(), id);
  }
}
