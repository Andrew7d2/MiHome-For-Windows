import assert from 'node:assert/strict';
import path from 'node:path';

export async function testIteration2161Ui(app, url, initial, screenshots) {
  const opening = app.waitForEvent('window');
  const id = await app.evaluate(async ({ BrowserWindow }) => {
    const w = new BrowserWindow({
      width: 1320,
      height: 920,
      show: true,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    await w.loadURL('about:blank');
    return w.id;
  });
  const page = await opening,
    errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.route('https://cdn.cnbj1.fds.api.mi-img.com/fixture-icon.png', (route) =>
      route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="50" height="90"><rect x="10" y="5" width="30" height="80" rx="5" fill="#bcc7c9"/></svg>',
      }),
    );
    await page.addInitScript((initial) => {
      const current = structuredClone(initial),
        listeners = new Set();
      current.mode = 'demo';
      current.settings.theme = 'dark';
      current.devices.find((d) => d.kind === 'light').icon =
        'https://cdn.cnbj1.fds.api.mi-img.com/fixture-icon.png';
      const d = current.devices.find((d) => d.kind === 'purifier');
      d.properties = [
        {
          key: '9.1',
          siid: 9,
          piid: 1,
          name: 'mode',
          description: '模式',
          format: 'uint8',
          access: ['read', 'write'],
          value: 0,
          status: 'ok',
          updatedAt: Date.now(),
          values: [
            { value: 0, description: '自动' },
            { value: 1, description: '最爱' },
            { value: 2, description: '睡眠' },
          ],
        },
      ];
      d.specLoaded = true;
      d.online = true;
      const fixture = (window.__i2161 = { current, writes: [], saved: 0, failNext: false });
      const emit = () => {
        listeners.forEach((fn) => fn(structuredClone(current)));
        return structuredClone(current);
      };
      fixture.emit = emit;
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
        accounts: async () => [],
        getDevice: async (did) => structuredClone(current.devices.find((d) => d.did === did)),
        saveSettings: async (settings) => {
          fixture.saved++;
          current.settings = settings;
          return emit();
        },
        setProperty: async (request) => {
          fixture.writes.push(request);
          if (fixture.failNext) {
            fixture.failNext = false;
            throw Error('模式切换测试失败');
          }
          const device = current.devices.find((d) => d.did === request.did),
            p = device.properties.find((p) => p.siid === request.siid && p.piid === request.piid);
          p.value = request.value;
          p.updatedAt = Date.now();
          emit();
          return structuredClone(device);
        },
        setTrayExpanded: async () => {},
        minimize() {},
        close() {},
        showMain() {},
      };
    }, initial);
    await page.goto(url);
    await page.locator('.hero-card').waitFor();
    const nav = async (label) => {
      await page
        .locator('.sidebar .nav-item')
        .filter({ hasText: new RegExp('^' + label + '$') })
        .click();
    };
    const select = async (label, value) => {
      const choices = page.getByRole('group', { name: label, exact: true });
      if (await choices.count()) {
        await choices.getByRole('button', { name: value, exact: true }).click();
        return;
      }
      await page.getByRole('combobox', { name: label, exact: true }).click();
      await page.getByRole('option', { name: value, exact: true }).click();
    };
    const settle = async () => {
      await page.mouse.move(3, 3);
      await page.evaluate(async () => {
        await Promise.all(
          document
            .getAnimations()
            .filter((a) => a.effect?.getTiming().iterations !== Infinity)
            .map((a) => a.finished.catch(() => {})),
        );
      });
    };
    await nav('设备');
    const purifier = await page.evaluate(
      () => window.__i2161.current.devices.find((d) => d.kind === 'purifier').name,
    );
    await page
      .locator('.device-card')
      .filter({ hasText: purifier })
      .locator('.device-card-main')
      .click();
    const mode = page.getByRole('group', { name: '模式', exact: true });
    await mode.waitFor();
    assert.equal(await page.locator('.model-label').count(), 0);
    assert.equal(
      await page
        .locator('.detail-drawer')
        .getByRole('button', { name: '设置', exact: true })
        .count(),
      0,
    );
    await select('模式', '最爱');
    await page.waitForFunction(() => window.__i2161.writes.length === 1);
    assert.equal(await page.evaluate(() => window.__i2161.writes[0].value), 1);
    await select('模式', '最爱');
    assert.equal(await page.evaluate(() => window.__i2161.writes.length), 1);
    await page.evaluate(() => (window.__i2161.failNext = true));
    await select('模式', '睡眠');
    await page.getByRole('alert').filter({ hasText: '模式切换测试失败' }).waitFor();
    assert.equal(await mode.getByRole('button', { pressed: true }).innerText(), '最爱');
    assert.equal(await page.evaluate(() => window.__i2161.writes.length), 2);
    await page.getByRole('button', { name: '关闭错误提示', exact: true }).click();
    await select('模式', '睡眠');
    await page.waitForFunction(() => window.__i2161.writes.length === 3);
    await settle();
    await page.screenshot({ path: path.join(screenshots, '2.1.6.1-设备选中即切换.png') });
    await page.getByRole('button', { name: '关闭详情', exact: true }).click();
    await nav('设置');
    assert.equal(await page.getByRole('combobox', { name: '米家服务器', exact: true }).count(), 0);
    assert.equal(await page.locator('fieldset.home-shortcut-settings').count(), 0);
    assert.equal(
      await page.locator('.tariff-settings').evaluate((n) => getComputedStyle(n).borderTopWidth),
      '0px',
    );
    assert.equal(
      await page
        .locator('.environment-source-settings')
        .evaluate((n) => getComputedStyle(n).backgroundColor),
      'rgba(0, 0, 0, 0)',
    );
    await page.getByRole('textbox', { name: '动作快捷键 1', exact: true }).fill('Ctrl+Alt+L');
    await page.getByRole('button', { name: '添加快捷动作', exact: true }).click();
    await select('快捷动作 2', '场景 · ' + initial.scenes[0].name);
    await page.getByRole('textbox', { name: '动作快捷键 2', exact: true }).fill('Alt+Control+L');
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '动作快捷键不能重复' }).waitFor();
    assert.equal(await page.evaluate(() => window.__i2161.saved), 0);
    await page.getByRole('textbox', { name: '动作快捷键 2', exact: true }).fill('Ctrl+Alt+P');
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await page.waitForFunction(() => window.__i2161.saved === 1);
    const rows = await page.evaluate(
      () => Object.values(window.__i2161.current.settings.homeActionShortcuts)[0],
    );
    assert.equal(rows.length, 2);
    assert.equal(rows[1].sceneId, initial.scenes[0].id);
    await page.locator('.home-shortcut-settings').scrollIntoViewIfNeeded();
    await settle();
    await page.screenshot({ path: path.join(screenshots, '2.1.6.1-多组快捷动作.png') });
    await page.getByRole('button', { name: '删除快捷动作 1', exact: true }).click();
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await page.waitForFunction(() => window.__i2161.saved === 2);
    await nav('首页');
    await nav('设置');
    assert.equal(await page.locator('.home-shortcut-row').count(), 1);
    assert.equal(
      await page.getByRole('textbox', { name: '动作快捷键 1', exact: true }).inputValue(),
      'Ctrl+Alt+P',
    );
    await page.locator('.environment-source-settings').scrollIntoViewIfNeeded();
    await settle();
    await page.screenshot({ path: path.join(screenshots, '2.1.6.1-温湿度来源设置.png') });
    await nav('环境');
    await page.locator('.nav-item.active').hover();
    await page.waitForFunction(
      () =>
        getComputedStyle(document.querySelector('.nav-item.active')).backgroundColor ===
        'rgb(53, 53, 53)',
    );
    assert.equal(
      await page.locator('.nav-item.active').evaluate((n) => getComputedStyle(n).backgroundColor),
      'rgb(53, 53, 53)',
    );
    await page.getByRole('combobox', { name: '选择家庭', exact: true }).click();
    assert.equal(
      await page
        .getByRole('combobox', { name: '选择家庭', exact: true })
        .evaluate((n) => getComputedStyle(n).boxShadow),
      'none',
    );
    await page.keyboard.press('Escape');
    await nav('电量');
    assert.equal(
      await page
        .getByText('电费为估算，未监测设备与缺失记录不计入，不代表电网账单。', { exact: false })
        .count(),
      0,
    );
    await page.evaluate(() => {
      window.__i2161.current.settings.theme = 'light';
      window.__i2161.emit();
    });
    await nav('设置');
    await page.locator('.home-shortcut-settings').scrollIntoViewIfNeeded();
    await settle();
    await page.screenshot({ path: path.join(screenshots, '2.1.6.1-浅色设置.png') });
    await nav('房间');
    await page.locator('.full-room-grid .room-shortcuts img.device-artwork').first().waitFor();
    const sizes = await page.locator('.full-room-grid .room-card').evaluateAll((nodes) =>
      nodes.map((node) => ({
        height: node.getBoundingClientRect().height,
        shortcuts: node.querySelector('.room-shortcuts').getBoundingClientRect().height,
      })),
    );
    assert.ok(sizes.length >= 2);
    assert.ok(
      Math.max(...sizes.map((s) => s.height)) - Math.min(...sizes.map((s) => s.height)) < 1,
    );
    assert.ok(
      Math.max(...sizes.map((s) => s.shortcuts)) - Math.min(...sizes.map((s) => s.shortcuts)) < 1,
    );
    await settle();
    await page.screenshot({
      path: path.join(screenshots, '2.1.6.1-统一房间卡片.png'),
      fullPage: true,
    });
    await page.getByRole('combobox', { name: '选择家庭', exact: true }).click();
    await settle();
    assert.equal(
      await page
        .getByRole('combobox', { name: '选择家庭', exact: true })
        .evaluate((n) => getComputedStyle(n).borderColor),
      'rgba(0, 0, 0, 0)',
    );
    await page.screenshot({ path: path.join(screenshots, '2.1.6.1-家庭选择柔和边界.png') });
    await page.keyboard.press('Escape');
    const trayUrl = new URL(url);
    trayUrl.searchParams.set('tray', '1');
    await page.goto(trayUrl.href);
    await page.locator('.tray-mode .environment-pill').waitFor({ state: 'visible' });
    await settle();
    await page.screenshot({ path: path.join(screenshots, '2.1.6.1-托盘温湿度.png') });
    await page.evaluate(() => {
      const c = window.__i2161.current,
        sensors = c.devices.filter((d) => d.kind === 'sensor');
      c.settings.environmentSources[JSON.stringify(['demo', c.homeId])] = {
        temperature: JSON.stringify([
          sensors[0].did,
          sensors[0].properties.find((p) => p.name === 'temperature').key,
        ]),
        humidity: JSON.stringify([
          sensors[1].did,
          sensors[1].properties.find((p) => /humidity/.test(p.name)).key,
        ]),
      };
      window.__i2161.emit();
    });
    await page.waitForFunction(
      () => document.querySelectorAll('.environment-pill .sensor-tag').length === 2,
    );
    for (const width of [320, 420, 600, 1040]) {
      await page.setViewportSize({ width, height: 800 });
      await settle();
      const geometry = await page.locator('.topbar-actions').evaluate((n) => {
        const pill = n.querySelector('.environment-pill'),
          button = n.querySelector('.open-main-button'),
          p = pill.getBoundingClientRect(),
          b = button.getBoundingClientRect();
        return {
          first: n.firstElementChild === pill,
          left: p.left,
          right: p.right,
          buttonAfter: b.top > p.top || b.left >= p.right,
          visible: [...pill.querySelectorAll('.environment-reading-group > span')].every((el) => {
            const rect = el.getBoundingClientRect();
            return (
              getComputedStyle(el).display !== 'none' &&
              rect.width > 0 &&
              rect.left >= p.left &&
              rect.right <= p.right
            );
          }),
          groups: pill.querySelectorAll('.environment-reading-group').length,
          roomsVisible: [...pill.querySelectorAll('.sensor-tag')].every(
            (el) => getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0,
          ),
        };
      });
      assert.ok(
        geometry.first &&
          geometry.buttonAfter &&
          geometry.visible &&
          geometry.roomsVisible &&
          geometry.groups === 2,
        JSON.stringify({ width, ...geometry }),
      );
      assert.ok(geometry.left >= 0 && geometry.right <= width);
      await page
        .locator('.topbar')
        .screenshot({ path: path.join(screenshots, `2.1.6.1-托盘顶栏-${width}.png`) });
    }
    assert.deepEqual(errors, []);
    console.log(
      JSON.stringify({
        iteration2161: true,
        immediateEnum: true,
        revertOnFailure: true,
        shortcutsMultiple: true,
        legacyAndConflict: true,
        trayReadings: true,
        quietNav: true,
        rendererErrors: errors,
      }),
    );
  } catch (error) {
    await page.screenshot({ path: path.join(screenshots, '2.1.6.1-失败.png') });
    throw error;
  } finally {
    await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.destroy(), id);
  }
}
