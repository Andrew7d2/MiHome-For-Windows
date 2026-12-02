import assert from 'node:assert/strict';
import path from 'node:path';
export async function testSpeakerMusicUi(application, rendererUrl, initial, screenshots) {
  const opened = application.waitForEvent('window');
  const id = await application.evaluate(async ({ BrowserWindow }) => {
    const w = new BrowserWindow({
      width: 1040,
      height: 800,
      show: true,
      frame: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    await w.loadURL('about:blank');
    return w.id;
  });
  const page = await opened,
    errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.addInitScript((initial) => {
      const current = structuredClone(initial);
      current.mode = 'demo';
      current.settings.zoom = 1;
      const speaker = current.devices.find((d) => d.kind === 'speaker');
      speaker.nowPlaying = {
        id: 'song-0',
        duration: 240000,
        position: 30000,
        positionAt: Date.now(),
        lyrics: [
          { at: 0, text: '听见风的声音' },
          { at: 30000, text: '今天的阳光正好' },
        ],
        title: '晴天的旋律',
        artist: '示例歌手',
        updatedAt: Date.now(),
        stale: false,
      };
      const callbacks = new Set();
      const emit = () => {
        callbacks.forEach((fn) => fn(structuredClone(current)));
        return structuredClone(current);
      };
      const state = (window.__musicTest = {
        reads: 0,
        writes: [],
        mode: 'list',
        current: 'song-0',
        failMode: false,
        failRead: false,
        expand: [],
        delay: false,
        finish: null,
        delayPlay: false,
        finishPlay: null,
        failPlay: false,
      });
      const tracks = (id, offset) =>
        Array.from({ length: offset === 0 ? 3 : 1 }, (_, i) => ({
          id: `song-${offset + i}`,
          title:
            i === 1
              ? '一首名称很长很长的歌曲：漫步在夕阳与晚风之间'
              : '晴天的旋律 ' + (offset + i + 1),
          artist: '示例歌手',
          index: offset + i,
        }));
      window.mihome = {
        bootstrap: async () => structuredClone(current),
        onSnapshot: (fn) => {
          callbacks.add(fn);
          return () => callbacks.delete(fn);
        },
        getDevice: async (did) => structuredClone(current.devices.find((d) => d.did === did)),
        setTrayExpanded: async (expanded) => {
          state.expand.push(expanded);
        },
        refresh: async () => emit(),
        history: async () => [],
        energyHistory: async () => [],
        messages: async () => [],
        speakerMusic: async (did, listId = 'queue', offset = 0) => {
          state.reads++;
          if (state.failRead) throw Error('音乐列表读取失败');
          const result = {
            listId,
            mode: state.mode,
            currentId: state.current,
            playlists: [
              { id: 'favorites', name: '我喜欢的音乐', count: 4 },
              { id: 'evening', name: '晚间轻听', count: 4 },
            ],
            tracks: tracks(listId, offset),
            total: 4,
            ...(listId === 'queue'
              ? { sourceListId: 'favorites', sourceListName: '我喜欢的音乐', deviceQueueCount: 2 }
              : {}),
            ...(offset === 0 ? { nextOffset: 3 } : {}),
          };
          if (state.delay) await new Promise((resolve) => (state.finish = resolve));
          return result;
        },
        playSpeakerMusic: async (did, selection) => {
          state.writes.push({ type: 'song', ...selection });
          if (state.delayPlay) await new Promise((resolve) => (state.finishPlay = resolve));
          if (state.failPlay) throw Error('点歌指令未被音箱确认');
          state.current = selection.trackId;
          speaker.nowPlaying = {
            ...speaker.nowPlaying,
            id: selection.trackId,
            position: 0,
            title: '已选择的歌曲',
            artist: '示例歌手',
            updatedAt: Date.now(),
            stale: false,
          };
          emit();
          return structuredClone(speaker);
        },
        seekSpeaker: async (did, position, trackId) => {
          state.writes.push({ type: 'seek', position, trackId });
          speaker.nowPlaying.position = position;
          speaker.nowPlaying.positionAt = Date.now();
          emit();
          return structuredClone(speaker);
        },
        setSpeakerMode: async (did, mode) => {
          state.writes.push({ type: 'mode', mode });
          if (state.failMode) throw Error('音箱暂未确认播放模式');
          state.mode = mode;
          return mode;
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
    const url = new URL(rendererUrl);
    url.searchParams.set('tray', '1');
    await page.goto(url.href);
    await page.getByRole('button', { name: '打开音乐与歌单', exact: true }).click();
    const drawer = page.getByLabel('音乐与歌单', { exact: true });
    await drawer.locator('.music-song').first().waitFor();
    assert.equal(
      await page.evaluate(() => window.__musicTest.writes.length),
      0,
      'Opening the record only reads',
    );
    assert.equal(await page.evaluate(() => window.__musicTest.expand.at(-1)), true);
    assert.equal(await page.locator('.speaker-transport button').count(), 3);
    assert.equal(await drawer.locator('.music-player-summary .speaker-turntable').count(), 1);
    assert.ok(
      (await drawer.locator('.music-player-summary strong').innerText()).includes(
        '晴天的旋律 · 示例歌手',
      ),
    );
    assert.equal(await drawer.locator('.speaker-lyric').innerText(), '今天的阳光正好');
    assert.ok(
      (await drawer.locator('.music-list-description').innerText()).includes('已加载 3 / 4 首'),
    );
    const slider = page.getByRole('slider', { name: '播放进度', exact: true });
    await slider.focus();
    await slider.press('ArrowRight');
    await page.waitForFunction(() => window.__musicTest.writes.some((w) => w.type === 'seek'));
    assert.equal((await page.evaluate(() => window.__musicTest.writes))[0].position, 31000);
    await page.evaluate(() => (window.__musicTest.writes = []));
    await drawer.locator('.music-song').nth(1).click();
    await page.waitForFunction(() => !document.querySelector('.music-feedback'));
    assert.equal(
      (await page.evaluate(() => window.__musicTest.writes))[0].sourceListId,
      'favorites',
    );
    await page.evaluate(() => (window.__musicTest.writes = []));
    await page.waitForFunction(() => {
      const main = document.querySelector('.main-shell').getBoundingClientRect();
      const detail = document.querySelector('.speaker-music-drawer').getBoundingClientRect();
      return main.right <= detail.left + 2;
    });
    await page.screenshot({ path: path.join(screenshots, '音箱-点击唱片打开音乐菜单.png') });
    await drawer.getByRole('button', { name: '我的歌单' }).click();
    await drawer.getByRole('button', { name: /晚间轻听/ }).click();
    await drawer.locator('.music-song').first().waitFor();
    assert.equal(
      await page.evaluate(() => window.__musicTest.writes.length),
      0,
      'Browsing another playlist does not start playback',
    );
    await drawer.getByRole('button', { name: '加载更多歌曲' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.music-song').length === 4);
    await page.evaluate(() => (window.__musicTest.delayPlay = true));
    await drawer.locator('.music-song').nth(1).click();
    await page.waitForFunction(() => window.__musicTest.writes.length === 1);
    await drawer.locator('.music-feedback[role="status"]').waitFor();
    assert.ok((await drawer.locator('.music-feedback').innerText()).includes('正在切换'));
    await page.evaluate(() => {
      window.__musicTest.delayPlay = false;
      window.__musicTest.finishPlay();
    });
    await drawer.locator('.music-feedback').waitFor({ state: 'hidden' });
    assert.equal(
      await drawer.locator('.music-song').count(),
      4,
      'Playing does not discard loaded pages',
    );
    assert.equal((await page.evaluate(() => window.__musicTest.writes))[0].listId, 'evening');
    await page.evaluate(() => (window.__musicTest.failPlay = true));
    await drawer.locator('.music-song').last().click();
    await drawer.getByRole('alert').waitFor();
    const feedback = await drawer.getByRole('alert').boundingBox();
    assert.ok(
      feedback.y >= 0 && feedback.y + feedback.height <= 800,
      'Failure stays visible beside a scrolled song list',
    );
    await page.evaluate(() => (window.__musicTest.failPlay = false));
    await drawer.getByRole('button', { name: '单曲循环', exact: true }).click();
    await page.waitForFunction(
      () =>
        document.querySelector('.music-modes button:nth-child(2)').getAttribute('aria-pressed') ===
        'true',
    );
    await page.evaluate(() => (window.__musicTest.failMode = true));
    await drawer.getByRole('button', { name: '随机播放', exact: true }).click();
    await drawer.getByRole('alert').waitFor();
    assert.equal(
      await drawer
        .getByRole('button', { name: '单曲循环', exact: true })
        .getAttribute('aria-pressed'),
      'true',
    );
    const writeCount = await page.evaluate(() => window.__musicTest.writes.length);
    await page.waitForTimeout(300);
    assert.equal(
      await page.evaluate(() => window.__musicTest.writes.length),
      writeCount,
      'No automatic control retry',
    );
    await drawer.getByRole('button', { name: '返回我的歌单' }).click();
    await drawer.getByRole('button', { name: /我喜欢的音乐/ }).waitFor();
    await page.screenshot({ path: path.join(screenshots, '音箱-歌单选择.png') });
    await page.evaluate(() => (window.__musicTest.failRead = true));
    await drawer.getByRole('button', { name: '刷新音乐列表' }).click();
    await drawer.getByRole('alert').waitFor();
    await page.evaluate(() => (window.__musicTest.failRead = false));
    await drawer.getByRole('button', { name: '重新读取' }).click();
    await drawer.getByRole('alert').waitFor({ state: 'hidden' });
    for (const width of [320, 600]) {
      await application.evaluate(
        ({ BrowserWindow }, { id, width }) => BrowserWindow.fromId(id).setContentSize(width, 800),
        { id, width },
      );
      await page.waitForTimeout(200);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await drawer.getByRole('button', { name: '关闭音乐菜单' }).waitFor();
    }
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'hidden' });
    assert.equal(
      await page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
      '打开音乐与歌单',
    );
    await page.evaluate(() => (window.__musicTest.delay = true));
    await page.getByRole('button', { name: '打开音乐与歌单', exact: true }).click();
    await page.waitForFunction(() => window.__musicTest.finish !== null);
    await drawer.getByRole('button', { name: '关闭音乐菜单' }).click();
    await page.evaluate(() => window.__musicTest.finish());
    await page.waitForTimeout(100);
    assert.equal(await drawer.count(), 0);
    assert.deepEqual(errors, []);
    console.log(
      JSON.stringify({
        speakerMusicUi: true,
        recordEntry: true,
        openReadOnly: true,
        playlistBrowseReadOnly: true,
        playlistSelection: true,
        pagination: true,
        progressSeek: true,
        sourcePlaylistSelection: true,
        songConfirmationFeedback: true,
        loadedPagesRetained: true,
        recordAndSyncedLyric: true,
        modeConfirmation: true,
        failureNoRetry: true,
        closePendingRead: true,
        responsive: [320, 600, 1040],
      }),
    );
  } finally {
    await application.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.destroy(), id);
  }
}
