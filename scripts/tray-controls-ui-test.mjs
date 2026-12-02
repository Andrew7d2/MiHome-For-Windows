import assert from 'node:assert/strict';
import path from 'node:path';

export async function testTrayControlsUi(application, rendererUrl, initial, screenshots) {
  const opened = application.waitForEvent('window');
  const id = await application.evaluate(async ({ BrowserWindow }) => {
    const window = new BrowserWindow({
      width: 600,
      height: 780,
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
      (snapshot) => {
        const current = structuredClone(snapshot);
        const saved = localStorage.getItem(snapshot.trayTestStorageKey);
        if (saved) current.settings = JSON.parse(saved);
        current.mode = 'demo';
        const speaker = current.devices.find((d) => d.kind === 'speaker');
        const playing = speaker.properties.find((p) => p.name === 'playing-state');
        playing.value = 1;
        speaker.actions = [
          ...['previous', 'play', 'pause', 'next'].map((name, i) => ({
            siid: 3,
            aiid: i + 1,
            name,
            description: name,
            in: [],
            out: [],
          })),
          {
            siid: 5,
            aiid: 1,
            name: 'execute-text-directive',
            description: '文字指令',
            in: [1],
            out: [],
          },
        ];
        current.devices.push({
          ...structuredClone(speaker),
          did: 'fake-camera',
          name: '卧室摄像头',
          model: 'chuangmi.camera.ipc019',
          kind: 'speaker',
        });
        const listeners = new Set();
        const emit = () => {
          listeners.forEach((fn) => fn(structuredClone(current)));
          return structuredClone(current);
        };
        const state = (window.__trayControls = {
          voices: [],
          scenes: [],
          actions: [],
          failAction: false,
          failSettings: false,
          writes: [],
          failVoice: true,
          remotePlaying: 1,
          trackTitle: '测试歌曲',
          trackArtist: '测试歌手',
          trackCover: undefined,
          reads: 0,
          failScene: true,
          finishVoice: null,
          finishScene: null,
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
          getDevice: async (did) => {
            state.reads++;
            if (did === speaker.did) {
              playing.value = state.remotePlaying;
              playing.status = state.remotePlaying === null ? 'stale' : 'ok';
              speaker.nowPlaying = {
                title: state.trackTitle,
                artist: state.trackArtist,
                cover: state.trackCover,
                updatedAt: Date.now(),
                stale: state.remotePlaying === null,
                lyrics: [
                  { at: 0, text: '模拟第一行歌词' },
                  { at: 30_000, text: '模拟第二行歌词' },
                ],
                position: 1000,
                positionAt: Date.now(),
              };
              emit();
            }
            return structuredClone(current.devices.find((d) => d.did === did));
          },
          setProperty: async (request) => {
            state.writes.push(request);
            const d = current.devices.find((d) => d.did === request.did);
            const p = d.properties.find((p) => p.siid === request.siid && p.piid === request.piid);
            p.value = request.value;
            emit();
            return structuredClone(d);
          },
          invokeAction: async (did, siid, aiid, input) => {
            state.actions.push({ did, siid, aiid, input });
            if (state.failAction) throw new Error('播放测试失败');
            const action = speaker.actions.find((a) => a.siid === siid && a.aiid === aiid);
            if (action?.name === 'play' || action?.name === 'pause') {
              state.remotePlaying = playing.value = action.name === 'play' ? 1 : 2;
              playing.status = 'ok';
              emit();
            }
            return structuredClone(current.devices.find((d) => d.did === did));
          },
          runScene: async (id) => {
            state.scenes.push(id);
            if (state.failScene) throw new Error('场景测试失败');
            await new Promise((resolve) => (state.finishScene = resolve));
          },
          sendVoice: async (did, text) => {
            state.voices.push({ did, text });
            if (state.failVoice) throw new Error('指令测试失败');
            await new Promise((resolve) => (state.finishVoice = resolve));
          },
          saveSettings: async (settings) => {
            if (state.failSettings) throw new Error('场景显示设置保存失败');
            current.settings = settings;
            localStorage.setItem(snapshot.trayTestStorageKey, JSON.stringify(settings));
            return emit();
          },
          minimize() {},
          close() {},
          showMain() {},
        };
      },
      { ...initial, trayTestStorageKey: 'tray-scenes-' + Date.now() },
    );
    const url = new URL(rendererUrl);
    url.searchParams.set('tray', '1');
    await page.goto(url.href);
    await page.locator('.floating-speaker').waitFor();
    assert.deepEqual(
      await page.locator('main > section').evaluateAll((rows) => rows.map((row) => row.className)),
      ['panel tray-speakers', 'panel tray-scenes', 'panel tray-shortcuts tray-favorites'],
    );
    assert.equal(await page.locator('.tray-speaker-selector').count(), 0);
    assert.equal(await page.getByRole('button', { name: '完整控制' }).count(), 0);
    assert.equal(
      await page
        .locator('.tray-shortcut-grid')
        .evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length),
      2,
    );
    const beforeScroll = await page.locator('.floating-speaker').boundingBox();
    await page.locator('.page-content').evaluate((el) => (el.scrollTop = el.scrollHeight));
    assert.deepEqual(await page.locator('.floating-speaker').boundingBox(), beforeScroll);
    await page.locator('.page-content').evaluate((el) => (el.scrollTop = 0));
    assert.equal(await page.locator('.speaker-transport button').count(), 3);
    await page.waitForFunction(() =>
      document.querySelector('.speaker-now-playing')?.textContent?.includes('测试歌曲'),
    );
    assert.match(await page.locator('.speaker-now-playing').innerText(), /测试歌手/);
    assert.match(
      await page.locator('.speaker-now-playing strong').innerText(),
      /测试歌曲.*测试歌手/,
    );
    assert.equal(await page.locator('.speaker-lyric').innerText(), '模拟第一行歌词');
    const centered = await page
      .locator('.speaker-transport .transport-main')
      .evaluate((element) => {
        const button = element.getBoundingClientRect(),
          glyph = element.querySelector('svg').getBoundingClientRect();
        return (
          Math.abs(button.x + button.width / 2 - glyph.x - glyph.width / 2) < 1 &&
          Math.abs(button.y + button.height / 2 - glyph.y - glyph.height / 2) < 1
        );
      });
    assert.equal(centered, true);
    assert.equal(await page.locator('.speaker-record img').count(), 0);
    assert.equal(
      await page
        .locator('.speaker-record')
        .evaluate((el) => getComputedStyle(el).animationPlayState),
      'running',
    );
    await page.evaluate(() => {
      window.__trayControls.trackCover =
        'data:image/svg+xml,' +
        encodeURIComponent(
          '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#e2b780"/><circle cx="32" cy="32" r="18" fill="#b47752"/></svg>',
        );
      window.dispatchEvent(new Event('focus'));
    });
    await page.waitForFunction(
      () => document.querySelector('.speaker-record img')?.naturalWidth === 64,
    );
    await page
      .locator('.tray-speakers')
      .screenshot({ path: path.join(screenshots, '音箱-歌名旁唱片与封面.png') });
    const transportBounds = await page.locator('.speaker-transport').boundingBox();
    const trackBounds = await page.locator('.speaker-now-playing').boundingBox();
    assert.ok(
      transportBounds.x + transportBounds.width <= trackBounds.x,
      'Track metadata sits to the right of the three left-aligned controls',
    );
    await page.evaluate(() => {
      window.__trayControls.trackTitle = '切换后的一首很长很长的歌曲标题'.repeat(5);
      window.__trayControls.trackArtist = '切换后的歌手';
      window.dispatchEvent(new Event('focus'));
    });
    await page.waitForFunction(() =>
      document.querySelector('.speaker-now-playing')?.textContent?.includes('切换后的歌手'),
    );
    assert.equal(
      await page
        .locator('.speaker-now-playing strong')
        .evaluate((el) => getComputedStyle(el).textOverflow),
      'ellipsis',
    );
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.getByRole('button', { name: '暂停', exact: true }).click();
    assert.equal(
      await page
        .locator('.speaker-record')
        .evaluate((el) => getComputedStyle(el).animationPlayState),
      'paused',
    );
    await page.getByRole('button', { name: '播放', exact: true }).click();
    assert.equal(
      await page
        .locator('.speaker-record')
        .evaluate((el) => getComputedStyle(el).animationPlayState),
      'running',
    );
    await page.getByRole('button', { name: '暂停', exact: true }).click();
    await page.waitForFunction(() => window.__trayControls.actions.length === 3);
    assert.deepEqual(
      await page.evaluate(() => window.__trayControls.actions.map((a) => a.aiid)),
      [3, 2, 3],
    );
    assert.equal(await page.locator('.toast').count(), 0, 'Playback success stays quiet');
    await page.evaluate(() => {
      window.__trayControls.trackCover = 'data:image/png;base64,broken';
      window.dispatchEvent(new Event('focus'));
    });
    await page.waitForFunction(
      () =>
        document.querySelector('.speaker-turntable')?.getAttribute('aria-label') ===
        '唱片封面暂不可用',
    );
    assert.equal(await page.locator('.speaker-record img').count(), 0);
    await page.evaluate(() => (window.__trayControls.failAction = true));
    await page.getByRole('button', { name: '播放', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '播放测试失败' }).waitFor();
    assert.equal(await page.locator('.toast').count(), 0);
    await page.evaluate(() => (window.__trayControls.failAction = false));
    await page.evaluate(() => {
      window.__trayControls.remotePlaying = 1;
      window.dispatchEvent(new Event('focus'));
    });
    await page.getByRole('button', { name: '暂停', exact: true }).waitFor();
    assert.equal(
      await page.locator('.speaker-transport .transport-main').getAttribute('aria-label'),
      '暂停',
    );
    await page.evaluate(() => (window.__trayControls.remotePlaying = 0));
    await page.getByRole('button', { name: '播放', exact: true }).waitFor({ timeout: 8000 });
    assert.equal(
      await page.evaluate(() => window.__trayControls.actions.length),
      4,
      'Polling never sends playback commands',
    );
    await page.evaluate(() => {
      window.__trayControls.remotePlaying = 1;
      window.dispatchEvent(new Event('focus'));
    });
    await page.getByRole('button', { name: '暂停', exact: true }).waitFor();
    assert.equal(await page.locator('.confirmation-modal').count(), 0);
    assert.notEqual(await page.evaluate(() => window.__trayControls.actions[0].did), 'fake-camera');
    await page.getByRole('button', { name: '小爱对话', exact: true }).click();
    const voice = page.getByRole('textbox', { name: '音箱文字指令', exact: true });
    assert.equal(await voice.evaluate((input) => input.tagName), 'INPUT');
    await voice.fill('播放轻音乐');
    await voice.evaluate((input) =>
      input.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          isComposing: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    assert.equal(await page.evaluate(() => window.__trayControls.voices.length), 0);
    await voice.press('Enter');
    await page.waitForFunction(() => window.__trayControls.voices.length === 1);
    await page.getByRole('alert').filter({ hasText: '指令测试失败' }).waitFor();
    assert.equal(await voice.inputValue(), '播放轻音乐', 'Failed instructions keep the draft');
    await page.waitForTimeout(100);
    assert.equal(
      await page.evaluate(() => window.__trayControls.voices.length),
      1,
      'No automatic retry',
    );
    await page.evaluate(() => (window.__trayControls.failVoice = false));
    await voice.press('Enter');
    await page.waitForFunction(() => typeof window.__trayControls.finishVoice === 'function');
    await voice.press('Enter');
    assert.equal(
      await page.evaluate(() => window.__trayControls.voices.length),
      2,
      'Enter cannot duplicate an in-flight instruction',
    );
    await page.evaluate(() => window.__trayControls.finishVoice());
    await page.waitForFunction(
      () => document.querySelector('[aria-label="音箱文字指令"]').value === '',
    );
    assert.equal(await page.locator('.confirmation-modal').count(), 0);
    const scene = page.locator('.tray-scenes .tray-scene-list button').first();
    await scene.click();
    await page.getByRole('alert').filter({ hasText: '场景测试失败' }).waitFor();
    assert.equal(await page.evaluate(() => window.__trayControls.scenes.length), 1);
    await page.evaluate(() => (window.__trayControls.failScene = false));
    await scene.click();
    await page.waitForFunction(() => typeof window.__trayControls.finishScene === 'function');
    assert.equal(await scene.isDisabled(), true);
    assert.equal(await page.locator('.confirmation-modal').count(), 0);
    await page.evaluate(() => window.__trayControls.finishScene());
    await page.waitForFunction(
      () => !document.querySelector('.tray-scenes .tray-scene-list button').disabled,
    );
    const volume = page.getByRole('slider', { name: '音量', exact: true });
    await volume.fill('42');
    await volume.press('Tab');
    await page.waitForFunction(() => window.__trayControls.writes.length === 1);
    assert.equal(await page.evaluate(() => window.__trayControls.writes[0].value), 42);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.screenshot({ path: path.join(screenshots, '托盘-顶部播放与底部指令.png') });
    await page.evaluate(() => {
      window.__trayControls.remotePlaying = null;
      window.dispatchEvent(new Event('focus'));
    });
    await page.locator('.speaker-state-unknown').waitFor();
    assert.ok(await page.getByRole('button', { name: '暂停', exact: true }).isEnabled());
    const configure = async () => {
      await page.goto(rendererUrl);
      await page.locator('.sidebar .nav-item').filter({ hasText: /^智能/ }).click();
      await page.locator('.scene-card .scene-tray-toggle').first().waitFor();
    };
    await configure();
    const options = page.locator('.scene-card .scene-tray-toggle');
    const count = await options.count();
    assert.ok(count > 1);
    const beforeCommands = await page.evaluate(() => window.__trayControls.scenes.length);
    await page.getByRole('button', { name: '全部隐藏', exact: true }).click();
    await page.waitForFunction(() =>
      [...document.querySelectorAll('.scene-card .scene-tray-toggle')].every(
        (item) => item.getAttribute('aria-checked') === 'false',
      ),
    );
    await options.first().focus();
    await options.first().press('Space');
    await page.waitForFunction(
      () =>
        document.querySelector('.scene-card .scene-tray-toggle').getAttribute('aria-checked') ===
        'true',
    );
    assert.equal(
      await page.evaluate(() => window.__trayControls.scenes.length),
      beforeCommands,
      'Display toggle does not execute a scene',
    );
    await page.evaluate(() => (window.__trayControls.failSettings = true));
    await options.first().click();
    await page.getByRole('alert').filter({ hasText: '场景显示设置保存失败' }).waitFor();
    assert.equal(await options.first().getAttribute('aria-checked'), 'true');
    assert.equal(await page.evaluate(() => window.__trayControls.scenes.length), beforeCommands);
    await page.evaluate(() => (window.__trayControls.failSettings = false));
    await page.getByRole('button', { name: '关闭错误提示', exact: true }).click();
    const toast = page.getByRole('button', { name: '关闭提示', exact: true });
    if (await toast.count()) await toast.click();
    await page.locator('.page-intro h2').click();
    await page.setViewportSize({ width: 1040, height: 800 });
    await page.screenshot({ path: path.join(screenshots, '场景-卡片托盘显示开关.png') });
    await page.setViewportSize({ width: 600, height: 710 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.goto(url.href);
    await page.locator('.tray-scenes').waitFor();
    assert.equal(await page.locator('.tray-scenes .tray-scene-list button').count(), 1);
    await page.reload();
    await page.locator('.tray-scenes').waitFor();
    assert.equal(await page.locator('.tray-scenes .tray-scene-list button').count(), 1);
    await configure();
    await page.getByRole('button', { name: '全部隐藏', exact: true }).click();
    await page.waitForFunction(() =>
      [...document.querySelectorAll('.scene-card .scene-tray-toggle')].every(
        (item) => item.getAttribute('aria-checked') === 'false',
      ),
    );
    await page.goto(url.href);
    await page.locator('.tray-scenes').waitFor();
    assert.equal(await page.locator('.tray-scenes .tray-scene-list button').count(), 0);
    await configure();
    await page.getByRole('button', { name: '显示全部场景', exact: true }).click();
    await page.waitForFunction(() =>
      [...document.querySelectorAll('.scene-card .scene-tray-toggle')].every(
        (item) => item.getAttribute('aria-checked') === 'true',
      ),
    );
    await page.goto(url.href);
    await page.locator('.tray-scenes .tray-scene-list button').first().waitFor();
    assert.equal(await page.locator('.tray-scenes .tray-scene-list button').count(), count);
    await page.goto(rendererUrl);
    await page.locator('.sidebar .nav-item').filter({ hasText: /^设置/ }).click();
    assert.equal(await page.getByText('托盘手动场景', { exact: true }).count(), 0);
    assert.equal(await page.locator('.tray-scene-settings').count(), 0);
    assert.deepEqual(errors, []);
    console.log(
      JSON.stringify({
        trayControls: true,
        cameraExcluded: true,
        compactTransport: 3,
        playbackSuccessSilent: true,
        playbackFailureVisible: true,
        enterExecutes: true,
        voiceFailurePreservesDraft: true,
        noAutomaticRetry: true,
        directScene: true,
        duplicateSuppressed: true,
      }),
    );
  } finally {
    await application.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.destroy(), id);
  }
}
