import assert from 'node:assert/strict';
import path from 'node:path';

export async function testShellWeatherUi(application, rendererUrl, initial, screenshots) {
  const opened = application.waitForEvent('window');
  const id = await application.evaluate(async ({ BrowserWindow }) => {
    const window = new BrowserWindow({
      width: 1340,
      height: 940,
      show: true,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    await window.loadURL('about:blank');
    return window.id;
  });
  const page = await opened,
    errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.addInitScript((initial) => {
      const current = structuredClone(initial),
        listeners = new Set();
      current.mode = 'demo';
      current.settings.theme = 'dark';
      current.homes = [
        current.homes[0],
        { ...current.homes[0], id: 'other-fixture-home', name: '另一个家庭' },
      ];
      const sensors = current.devices.filter(
        (d) => d.kind === 'sensor' && d.properties.some((p) => p.name === 'temperature'),
      );
      const scope = JSON.stringify(['demo', current.homeId]);
      current.settings.environmentSources[scope] = {
        temperature: JSON.stringify([
          sensors[0].did,
          sensors[0].properties.find((p) => p.name === 'temperature').key,
        ]),
        humidity: JSON.stringify([
          sensors[0].did,
          sensors[0].properties.find((p) => /humidity/.test(p.name)).key,
        ]),
      };
      const speaker = current.devices.find((d) => d.kind === 'speaker');
      if (speaker)
        speaker.nowPlaying = {
          title: '晴天的旋律',
          artist: '示例歌手',
          position: 32000,
          duration: 240000,
          updatedAt: Date.now(),
          lyrics: [{ at: 0, text: '让音乐陪伴每一天' }],
        };
      delete current.settings.weatherLocation;
      const city = {
        id: '1816670',
        name: '北京',
        region: '北京市',
        country: '中国',
        latitude: 39.9075,
        longitude: 116.3972,
        timezone: 'Asia/Shanghai',
      };
      const fixture = (window.__shell = {
        current,
        saves: 0,
        weatherReads: 0,
        cities: [],
        selected: [],
        failSave: false,
      });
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
        saveSettings: async (settings) => {
          if (fixture.failSave) throw Error('保存失败测试');
          current.settings = settings;
          fixture.saves++;
          return emit();
        },
        weatherCities: async (query) => {
          fixture.cities.push(query);
          if (query === '错误') throw Error('城市搜索暂不可用');
          return query === '没有这个城市' ? [] : [city];
        },
        selectWeatherCity: async (location) => {
          current.settings.weatherLocation = location;
          current.settings.weatherCity = location.name;
          fixture.selected.push(location);
          return emit();
        },
        weather: async (location) => {
          fixture.weatherReads++;
          return {
            location,
            at: Date.now(),
            fetchedAt: Date.now(),
            temperature: 18,
            apparent: 17,
            humidity: 57,
            wind: 8,
            code: 2,
            day: true,
            timezone: city.timezone,
            days: Array.from({ length: 5 }, (_, i) => ({
              at: Date.now() + i * 86400000,
              code: i % 4,
              high: 23,
              low: 12,
              rain: 10,
            })),
          };
        },
        history: async () => [],
        energyHistory: async () => [],
        messages: async () => [],
        accounts: async () => [],
        speakerMusic: async (_did, listId = 'queue') => ({
          listId,
          total: 3,
          mode: 'list',
          currentId: 'song-0',
          playlists: [{ id: 'favorites', name: '我喜欢的音乐', count: 3 }],
          tracks: ['晴天的旋律', '一首很长很长的歌曲名称', '日落时分'].map((title, index) => ({
            id: `song-${index}`,
            title,
            artist: '示例歌手',
            index,
          })),
        }),
        getDevice: async (did) => structuredClone(current.devices.find((d) => d.did === did)),
        setTrayExpanded: async () => {},
        minimize() {},
        close() {},
        showMain() {},
      };
    }, initial);
    await page.goto(rendererUrl);
    await page.locator('.hero-card').waitFor();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await application.evaluate(
      ({ BrowserWindow }, id) => BrowserWindow.fromId(id).webContents.setZoomFactor(1),
      id,
    );
    const navigate = async (name) => {
      await page
        .locator('.sidebar .nav-item')
        .filter({ hasText: new RegExp('^' + name + '$') })
        .click();
      await page.waitForFunction(() => !document.querySelector('.loading-screen'));
    };
    const settle = async () => {
      await page.mouse.move(3, 3);
      await page.evaluate(async () => {
        await Promise.all(
          document
            .getAnimations()
            .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
            .map((animation) => animation.finished.catch(() => {})),
        );
      });
    };
    const audit = async (name) => {
      await settle();

      const pale = await page.evaluate(() =>
        [...document.querySelectorAll('body *')].flatMap((node) => {
          const rect = node.getBoundingClientRect(),
            style = getComputedStyle(node);
          if (
            rect.width * rect.height < 2400 ||
            rect.bottom < 0 ||
            rect.top > innerHeight ||
            style.visibility !== 'visible' ||
            style.display === 'none'
          )
            return [];
          if (
            node.closest(
              'svg, .room-art, .hero-art, .device-symbol, .speaker-turntable, .brand-symbol',
            )
          )
            return [];
          const rgba = style.backgroundColor.match(/[\d.]+/g)?.map(Number);
          return rgba && rgba[0] > 190 && rgba[1] > 190 && rgba[2] > 190 && (rgba[3] ?? 1) > 0.8
            ? [{ tag: node.tagName, cls: node.className, color: style.backgroundColor }]
            : [];
        }),
      );
      assert.deepEqual(pale, [], `${name} contains pale surfaces: ${JSON.stringify(pale)}`);
    };
    const firstRoom = await page.evaluate(
      () =>
        window.__shell.current.devices.find(
          (d) => d.kind === 'sensor' && d.properties.some((p) => p.name === 'temperature'),
        ).roomName,
    );
    assert.deepEqual(await page.locator('.environment-pill .sensor-tag').allTextContents(), [
      firstRoom,
    ]);
    await page.evaluate(() => {
      const c = window.__shell.current,
        sensors = c.devices.filter(
          (d) => d.kind === 'sensor' && d.properties.some((p) => p.name === 'temperature'),
        );
      c.settings.environmentSources[JSON.stringify(['demo', c.homeId])].humidity = JSON.stringify([
        sensors[1].did,
        sensors[1].properties.find((p) => /humidity/.test(p.name)).key,
      ]);
      window.__shell.emit();
    });
    await page.waitForFunction(
      () => document.querySelectorAll('.environment-pill .sensor-tag').length === 2,
    );
    assert.equal(
      await page.locator('.environment-pill').getByText('室内', { exact: true }).count(),
      0,
    );
    await page.getByRole('combobox', { name: '选择家庭', exact: true }).click();
    const menu = page.locator('.home-select-menu');
    await menu.waitFor();
    const geometry = await page.evaluate(() => {
      const t = document.querySelector('.sidebar-home > .select-trigger').getBoundingClientRect(),
        m = document.querySelector('.home-select-menu').getBoundingClientRect();
      return {
        left: Math.abs(t.left - m.left),
        width: Math.abs(t.width - m.width),
        gap: m.top - t.bottom,
      };
    });
    assert.ok(
      geometry.left < 2 && geometry.width < 2 && geometry.gap >= 5,
      JSON.stringify(geometry),
    );
    await audit('深色家庭选择');
    await page.screenshot({ path: path.join(screenshots, '黑色主题-家庭选择.png') });
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      window.__shell.current.settings.theme = 'light';
      window.__shell.emit();
    });
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    await page.getByRole('combobox', { name: '选择家庭', exact: true }).click();
    await settle();
    await page.screenshot({ path: path.join(screenshots, '浅色主题-家庭选择.png') });
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      window.__shell.current.mode = 'live';
      window.__shell.emit();
    });
    await page.locator('.demo-banner').waitFor({ state: 'hidden' });
    await settle();
    const gap = await page.evaluate(
      () =>
        document.querySelector('.hero-card').getBoundingClientRect().top -
        document.querySelector('.topbar').getBoundingClientRect().bottom,
    );
    assert.ok(gap >= 20, `Content must be separated from the header divider: ${gap}`);
    await page.screenshot({ path: path.join(screenshots, '顶栏间距与房间来源.png') });
    await page.evaluate(() => {
      window.__shell.current.mode = 'demo';
      window.__shell.current.settings.theme = 'dark';
      window.__shell.emit();
    });
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    const surfaces = await page
      .locator('.main-shell,.topbar,.sidebar,.hero-card,.panel')
      .evaluateAll((nodes) =>
        nodes.map((node) => ({
          cls: node.className,
          rgb: getComputedStyle(node).backgroundColor.match(/\d+/g)?.map(Number),
        })),
      );
    for (const { cls, rgb } of surfaces)
      if (rgb && rgb[3] !== 0)
        assert.ok(
          rgb[0] === rgb[1] && rgb[1] === rgb[2],
          `${cls} must use neutral black/grey, ${rgb}`,
        );
    for (const name of [
      '首页',
      '房间',
      '设备',
      '扫地机',
      '智能',
      '安防',
      '环境',
      '电量',
      '耗材',
      '设置',
    ]) {
      await navigate(name);
      await audit(name);
      await page.screenshot({
        path: path.join(screenshots, `深色修订-${name}.png`),
        fullPage: name === '首页',
      });
    }
    await navigate('设备');
    for (const name of ['客厅主灯', '客厅空调', '米家波轮洗衣机', '书房空气净化器']) {
      await page
        .locator('.device-card')
        .filter({ hasText: name })
        .locator('.device-card-main')
        .click();
      await page.locator('.control-device-title').waitFor();
      await audit(`${name}详情`);
      await page
        .locator('.detail-drawer')
        .evaluate((node) =>
          node.querySelector('details.other-functions')?.setAttribute('open', ''),
        );
      await audit(`${name}其他功能`);
      await page.screenshot({ path: path.join(screenshots, `深色修订-${name}详情.png`) });
      await page.getByRole('button', { name: '关闭详情', exact: true }).click();
    }
    await navigate('房间');
    await page.locator('.room-card-main').first().click();
    await page.locator('.drawer-room-hero').waitFor();
    await audit('房间详情');
    await page.screenshot({ path: path.join(screenshots, '深色修订-房间详情.png') });
    await page.getByRole('button', { name: '关闭详情', exact: true }).click();
    await navigate('设置');
    assert.equal(await page.locator('.settings-save').count(), 0);
    assert.equal(await page.getByText('设置已同步', { exact: true }).count(), 0);
    await page.locator('#refresh').fill('1800');
    await page.locator('.settings-save-floating').waitFor();
    assert.equal(
      await page
        .locator('.settings-save-floating')
        .evaluate((node) => getComputedStyle(node).position),
      'fixed',
    );
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(screenshots, '深色修订-浮动保存设置.png') });
    await page.evaluate(() => (window.__shell.failSave = true));
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await page.getByText('保存失败测试', { exact: true }).waitFor();
    assert.equal(await page.locator('.settings-save-floating').count(), 1);
    await page.evaluate(() => (window.__shell.failSave = false));
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await page.locator('.settings-save-floating').waitFor({ state: 'hidden' });
    await page.locator('#refresh').fill('300');
    await page.getByRole('button', { name: '取消修改', exact: true }).click();
    await page.locator('.settings-save-floating').waitFor({ state: 'hidden' });
    await navigate('首页');
    assert.equal(
      await page.evaluate(() => window.__shell.weatherReads),
      0,
      'No selected city means no weather request',
    );
    const title = await page.locator('.topbar h1').innerText();
    await page.getByRole('button', { name: '查看天气', exact: true }).click();
    await page.getByRole('complementary', { name: '城市天气' }).waitFor();
    assert.equal(await page.locator('.topbar h1').innerText(), title);
    await page.getByRole('textbox', { name: '搜索天气城市' }).fill('没有这个城市');
    await page.getByRole('button', { name: '搜索', exact: true }).click();
    await page.getByText('未找到城市，可尝试完整名称或拼音。').waitFor();
    await page.getByRole('textbox', { name: '搜索天气城市' }).fill('错误');
    await page.getByRole('button', { name: '搜索', exact: true }).click();
    await page.getByText('城市搜索暂不可用', { exact: true }).waitFor();
    await page.getByRole('textbox', { name: '搜索天气城市' }).fill('北京');
    await page.getByRole('button', { name: '搜索', exact: true }).click();
    await page.locator('.weather-city-list button').click();
    await page.locator('.weather-forecast > div').last().waitFor();
    assert.equal(await page.locator('.weather-forecast > div').count(), 5);
    assert.equal(await page.locator('.weather-temperature strong').innerText(), '18°');
    assert.equal(await page.evaluate(() => window.__shell.selected.length), 1);
    const weatherGeometry = await page.evaluate(() => {
      const clock = document.querySelector('.sidebar-clock').getBoundingClientRect(),
        date = document.querySelector('.sidebar-date').getBoundingClientRect(),
        weather = document.querySelector('.sidebar-weather').getBoundingClientRect(),
        temperature = document
          .querySelector('.sidebar-weather-temperature')
          .getBoundingClientRect(),
        city = document.querySelector('.sidebar-weather-city');
      return {
        topGap: Math.abs(clock.top - weather.top),
        bottomGap: Math.abs(clock.bottom - weather.bottom),
        horizontalGap: weather.left - clock.right,
        dateFits: date.right <= weather.left,
        temperatureFits: temperature.right <= weather.right + 0.5,
        cityFits: city.clientWidth >= city.scrollWidth,
        cityWidth: city.clientWidth,
        cityScroll: city.scrollWidth,
      };
    });
    assert.ok(
      weatherGeometry.topGap < 1 && weatherGeometry.bottomGap < 1,
      JSON.stringify(weatherGeometry),
    );
    assert.ok(
      weatherGeometry.horizontalGap >= 1 &&
        weatherGeometry.dateFits &&
        weatherGeometry.temperatureFits,
    );
    assert.ok(weatherGeometry.cityFits, JSON.stringify(weatherGeometry));
    await audit('天气菜单');
    await page.screenshot({ path: path.join(screenshots, '深色修订-城市天气.png') });
    await page.locator('.sidebar-time').screenshot({
      path: path.join(screenshots, '2.1.6.1-天气占满剩余空间.png'),
    });
    await page.evaluate(() => {
      window.__shell.current.settings.theme = 'light';
      window.__shell.emit();
    });
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    await settle();
    await page.locator('.sidebar-time').screenshot({
      path: path.join(screenshots, '2.1.6.1-浅色天气占满剩余空间.png'),
    });
    await page.evaluate(() => {
      window.__shell.current.settings.theme = 'dark';
      window.__shell.emit();
    });
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await page.getByRole('button', { name: '刷新天气', exact: true }).click();
    await page.waitForFunction(() => window.__shell.weatherReads === 2);
    await page.getByRole('button', { name: '查看消息', exact: true }).click();
    assert.equal(await page.locator('.weather-drawer').count(), 0);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '查看天气', exact: true }).click();
    await page.locator('.weather-forecast').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.weather-drawer').waitFor({ state: 'hidden' });

    const trayUrl = new URL(rendererUrl);
    trayUrl.searchParams.set('tray', '1');
    await page.goto(trayUrl.href);
    await page.locator('.tray-mode .tray-speakers').waitFor();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await audit('托盘');
    await page.screenshot({ path: path.join(screenshots, '深色修订-托盘.png') });
    await page.getByRole('button', { name: '打开音乐与歌单', exact: true }).click();
    await page.locator('.music-player-summary').waitFor();
    await page.locator('.music-song').last().waitFor();
    await audit('音乐菜单');
    await page.screenshot({ path: path.join(screenshots, '深色修订-音乐菜单.png') });
    await page.getByRole('button', { name: /我的歌单/ }).click();
    await page.locator('.music-playlist').waitFor();
    await audit('我的歌单');
    assert.equal(
      await page.locator('body').evaluate((node) => getComputedStyle(node).backgroundColor),
      'rgba(0, 0, 0, 0)',
      'Tray corners must keep transparency in dark mode',
    );
    assert.deepEqual(errors, []);
    console.log(
      JSON.stringify({
        shellWeather: true,
        darkPages: 10,
        floatingSave: true,
        weatherCitySelection: true,
        weatherFailureAndEmpty: true,
        rendererErrors: errors,
      }),
    );
  } catch (error) {
    await page.screenshot({ path: path.join(screenshots, '深色修订-失败.png') });
    throw error;
  } finally {
    await application.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.destroy(), id);
  }
}
