import assert from 'node:assert/strict';
import path from 'node:path';

export async function testControlsUi(application, rendererUrl, initial, screenshots) {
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
  try {
    await page.addInitScript((initial) => {
      const current = structuredClone(initial);
      current.mode = 'demo';
      current.settings.controlOrders = {};
      const listeners = new Set();
      const light = current.devices.find((d) => d.did === 'demo-light-1');
      light.properties[0].value = true;
      Object.assign(light.properties[1], {
        format: 'uint8',
        range: [1, 100, 1],
        value: 75,
        status: 'ok',
      });
      light.properties.push(
        {
          ...light.properties[1],
          key: '2.4',
          piid: 4,
          name: 'bright-scene',
          description: 'bright-scene',
          format: 'int32',
          range: [-2147483648, 2147483647, 1],
          value: 0,
        },
        {
          ...light.properties[1],
          key: '4.1',
          siid: 4,
          piid: 1,
          name: 'filter-life-level',
          description: '滤芯寿命',
          value: 38,
        },
      );
      light.actions.push(
        { siid: 4, aiid: 1, name: 'reset', description: '重置耗材', in: [], out: [] },
        { siid: 4, aiid: 2, name: 'configure', description: '设置耗材寿命', in: [1], out: [] },
        { siid: 7, aiid: 1, name: 'diagnose', description: '设备诊断', in: [], out: [] },
      );
      const speaker = current.devices.find((d) => d.kind === 'speaker');
      speaker.actions.push(
        { siid: 3, aiid: 3, name: 'previous', description: '上一首', in: [], out: [] },
        { siid: 3, aiid: 4, name: 'next', description: '下一首', in: [], out: [] },
        {
          siid: 5,
          aiid: 1,
          name: 'execute-text-directive',
          description: '文字指令',
          in: [1],
          out: [],
        },
      );
      speaker.properties.push({
        key: '5.1',
        siid: 5,
        piid: 1,
        name: 'text-content',
        description: '指令内容',
        format: 'string',
        access: [],
        status: 'unavailable',
      });
      speaker.properties.push({
        key: '3.6',
        siid: 3,
        piid: 6,
        name: 'playback-quality',
        description: '播放质量',
        format: 'uint8',
        access: ['read', 'write'],
        values: [
          { value: 0, description: '标准音质' },
          { value: 1, description: '高音质' },
        ],
        value: 0,
        status: 'ok',
      });
      const state = (window.__controlsUi = {
        writes: [],
        actions: [],
        voices: [],
        settings: [],
        failPlaybackQuality: false,
      });
      const emit = () => {
        listeners.forEach((listener) => listener(structuredClone(current)));
        return structuredClone(current);
      };
      window.mihome = {
        bootstrap: async () => structuredClone(current),
        onSnapshot: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        getDevice: async (did) => structuredClone(current.devices.find((d) => d.did === did)),
        setProperty: async (request) => {
          const device = current.devices.find((d) => d.did === request.did);
          const property = device.properties.find(
            (p) => p.siid === request.siid && p.piid === request.piid,
          );
          state.writes.push(structuredClone(request));
          if (property.name === 'filter-life-level') throw new Error('耗材寿命只读');
          if (property.name === 'playback-quality' && state.failPlaybackQuality)
            throw new Error('音质设置测试失败');
          property.value = request.value;
          property.updatedAt = Date.now();
          emit();
          return structuredClone(device);
        },
        invokeAction: async (did, siid, aiid, input) => {
          state.actions.push({ did, siid, aiid, input });
          return structuredClone(current.devices.find((d) => d.did === did));
        },
        sendVoice: async (did, text) => {
          state.voices.push({ did, text });
        },
        saveSettings: async (settings) => {
          state.settings.push(structuredClone(settings));
          current.settings = structuredClone(settings);
          return emit();
        },
        history: async () => [],
        energyHistory: async () => [],
        messages: async () => [],
        refresh: async () => emit(),
        minimize() {},
        close() {},
        showMain() {},
      };
    }, initial);
    await page.goto(rendererUrl);
    await page.waitForSelector('.sidebar .nav-item');
    await page.locator('.sidebar .nav-item').filter({ hasText: /^设备/ }).first().click();
    const search = page.getByPlaceholder('搜索设备名称、型号或房间');
    await search.fill('客厅主灯');
    await page.locator('.device-card-main').first().click();
    const drawer = page.locator('.detail-drawer');
    const more = drawer.locator('.other-functions');
    await more.waitFor();
    assert.equal(await more.getAttribute('open'), null);
    assert.equal(await page.evaluate(() => window.__controlsUi.writes.length), 0);
    const rawScene = drawer.getByRole('spinbutton', { name: 'bright-scene', exact: true });
    assert.equal(await rawScene.isVisible(), false);
    assert.equal(await drawer.getByRole('slider', { name: '亮度', exact: true }).count(), 1);
    assert.equal(
      await drawer.getByRole('slider', { name: 'bright-scene', exact: true }).count(),
      0,
    );

    await drawer.getByRole('switch', { name: '开关', exact: true }).click();
    await page.waitForFunction(() => window.__controlsUi.writes.length === 1);
    assert.equal(await page.evaluate(() => window.__controlsUi.writes[0].value), false);
    const brightness = drawer.getByRole('slider', { name: '亮度', exact: true });
    await brightness.fill('50');
    assert.equal(await page.evaluate(() => window.__controlsUi.writes.length), 1);
    await brightness.press('Tab');
    await page.waitForFunction(() => window.__controlsUi.writes.length === 2);
    assert.equal(await page.evaluate(() => window.__controlsUi.writes[1].value), 50);

    await more.locator('summary').click();
    await rawScene.waitFor({ state: 'visible' });
    const lifetime = more.locator('.property-status').filter({ hasText: '滤芯寿命' });
    assert.match(await lifetime.innerText(), /只读/);
    assert.equal(await lifetime.locator('input, button').count(), 0);
    assert.equal(await more.getByText('重置耗材', { exact: true }).count(), 0);
    assert.equal(await more.getByText('设置耗材寿命', { exact: true }).count(), 0);
    assert.equal(await drawer.getByRole('button', { name: '重置耗材', exact: true }).count(), 0);
    assert.equal(
      await drawer.getByRole('button', { name: '设置耗材寿命', exact: true }).count(),
      0,
    );
    await rawScene.fill('123');
    await more
      .locator('.writable-property')
      .getByRole('button', { name: '设置', exact: true })
      .click();
    await page.waitForFunction(() => window.__controlsUi.writes.length === 3);
    assert.equal(await page.evaluate(() => window.__controlsUi.writes[2].value), 123);
    await drawer.getByRole('button', { name: '调整顺序', exact: true }).click();
    await drawer.getByRole('button', { name: '上移 亮度', exact: true }).click();
    await page.waitForFunction(() => window.__controlsUi.settings.length > 0);
    const saved = await page.evaluate(
      () => Object.values(window.__controlsUi.settings.at(-1).controlOrders)[0],
    );
    assert.deepEqual(saved, ['2.2', '2.1', '2.3', '2.4']);
    await drawer.getByRole('button', { name: '完成排序', exact: true }).click();
    if (screenshots)
      await page.screenshot({
        path: path.join(screenshots, 'MiHome-Windows-设备控制与只读耗材.png'),
      });

    await drawer.locator('.drawer-header .icon-button').last().click();
    await search.fill('小爱音箱');
    await page.locator('.device-card-main').first().click();
    await drawer.locator('.speaker-playback').waitFor();
    if (await page.locator('.toast').count())
      await page.getByRole('button', { name: '关闭提示', exact: true }).click();
    const playback = drawer.locator('.speaker-playback');
    for (const name of ['播放', '暂停', '上一首', '下一首'])
      assert.equal(await playback.getByRole('button', { name, exact: true }).isEnabled(), true);
    await playback.getByRole('button', { name: '播放', exact: true }).click();
    assert.equal(await page.evaluate(() => window.__controlsUi.actions.length), 0);
    await page.locator('.confirmation-modal .button.primary').click();
    await page.waitForFunction(() => window.__controlsUi.actions.length === 1);
    assert.equal(await page.evaluate(() => window.__controlsUi.actions[0].did), 'demo-speaker');
    await page.locator('.confirmation-modal').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('.toast').count(), 0, 'Detail playback success stays quiet');
    await more.locator('summary').click();
    const quality = more.locator('.writable-property').filter({ hasText: '播放质量' });
    await quality.getByRole('button', { name: '高音质', exact: true }).click();
    assert.equal(await quality.getByRole('button', { name: '设置', exact: true }).count(), 0);
    await page.waitForFunction(() => window.__controlsUi.writes.length === 4);
    assert.equal(await page.locator('.toast').count(), 0, 'Playback quality success stays quiet');
    await page.evaluate(() => (window.__controlsUi.failPlaybackQuality = true));
    await quality.getByRole('button', { name: '标准音质', exact: true }).click();
    assert.equal(await quality.getByRole('button', { name: '设置', exact: true }).count(), 0);
    await page.getByRole('alert').filter({ hasText: '音质设置测试失败' }).waitFor();
    assert.equal(await page.locator('.toast').count(), 0);
    await page.getByRole('button', { name: '关闭错误提示', exact: true }).click();
    await more.locator('summary').click();
    assert.equal(
      await drawer.getByRole('textbox', { name: '音箱文字指令', exact: true }).count(),
      0,
    );
    await page.getByRole('button', { name: '小爱对话', exact: true }).click();
    await page.getByRole('textbox', { name: '音箱文字指令', exact: true }).fill('播放轻音乐');
    await page.getByRole('textbox', { name: '音箱文字指令', exact: true }).press('Enter');
    assert.equal(await page.locator('.confirmation-modal').count(), 0);
    await page.waitForFunction(() => window.__controlsUi.voices.length === 1);
    assert.equal(await page.evaluate(() => window.__controlsUi.voices[0].text), '播放轻音乐');
    assert.equal(await drawer.getByRole('slider', { name: '音量', exact: true }).count(), 1);
    if (screenshots)
      await page.screenshot({ path: path.join(screenshots, 'MiHome-Windows-小爱播放控制.png') });
    assert.equal(await page.locator('.error-banner').count(), 0);
  } finally {
    await application.evaluate(
      ({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.destroy(),
      windowId,
    );
  }
}
