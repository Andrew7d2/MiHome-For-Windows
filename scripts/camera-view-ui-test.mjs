import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const server = await createServer({ server: { port: 0, host: '127.0.0.1' } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${server.resolvedUrls.local[0]}?demo=1`);
  await page.evaluate(async () => {
    const { bridge } = await import('/src/bridge.ts');
    // Native decoding is outside this fixture; dispatch playback events explicitly.
    document.addEventListener(
      'error',
      (event) => {
        if (event.isTrusted && event.target instanceof HTMLVideoElement)
          event.stopImmediatePropagation();
      },
      true,
    );
    const camera = (did, model) => ({
      did,
      model,
      name: did,
      kind: 'camera',
      online: true,
      homeId: 'fixture-home',
      homeName: '测试家庭',
      roomName: '客厅',
      properties: [],
      actions: [],
      specLoaded: true,
      cameraLocal: false,
    });
    window.cameraFixture = {
      starts: [],
      cancels: [],
      stops: [],
      pending: [],
      moves: [],
      homes: [],
    };
    Object.assign(bridge, {
      securityCameras: async () => [
        camera('客厅摄像头', 'chuangmi.camera.81ac1'),
        camera('庭院摄像头', 'isa.camera.cw501d'),
      ],
      startCamera: (...args) => {
        window.cameraFixture.starts.push(args);
        return new Promise((resolve, reject) =>
          window.cameraFixture.pending.push({ resolve, reject }),
        );
      },
      cancelCamera: async (did, lens) => {
        window.cameraFixture.cancels.push([did, lens]);
      },
      stopCamera: async (id) => {
        window.cameraFixture.stops.push(id);
      },
      moveCamera: async (...args) => {
        window.cameraFixture.moves.push(args);
        if (args[1] === 'home')
          await new Promise((resolve, reject) =>
            window.cameraFixture.homes.push({ resolve, reject }),
          );
      },
    });
  });
  await page
    .locator('.sidebar .nav-item')
    .filter({ hasText: /^安防$/ })
    .click();
  await page.locator('.security-camera-card').first().waitFor();
  assert.equal(await page.locator('.security-camera-card video').count(), 3);
  assert.equal(await page.locator('.security-camera-card video[src]').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.cameraFixture.starts), []);
  const text = await page.locator('.security-page').innerText();
  assert.doesNotMatch(text, /异地连接检测|连接帮助|允许网络通信|无声观看/);
  const first = page.locator('.security-camera-card').first();
  const second = page.locator('.security-camera-card').nth(1);
  assert.equal(await second.getByRole('group', { name: '镜头选择' }).count(), 0);
  const previews = await second.locator('.camera-preview').all();
  assert.equal(previews.length, 2);
  const viewport = second.locator('.camera-frames');
  assert.equal(await viewport.count(), 1);
  assert.equal(
    await viewport.locator('.camera-placeholder').count(),
    1,
    'The idle dual camera shows one placeholder for the entire viewing window',
  );
  assert.equal(
    await viewport.locator('.camera-lens-label').count(),
    0,
    'The idle viewer does not appear as two labeled players',
  );
  const idlePlaceholder = await viewport.locator('.camera-placeholder').boundingBox();
  const idleViewport = await viewport.boundingBox();
  assert.ok(Math.abs(idlePlaceholder.height - idleViewport.height) <= 2);
  assert.ok(Math.abs(idlePlaceholder.width - idleViewport.width) <= 2);
  const statusColor = await viewport
    .locator('.camera-placeholder strong')
    .evaluate((element) => getComputedStyle(element).color.match(/\d+/g).slice(0, 3).map(Number));
  assert.ok(
    Math.min(...statusColor) >= 180,
    'The shared status stays legible on the dark viewport',
  );
  const viewportStyle = await viewport.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      gap: parseFloat(style.rowGap),
      border: parseFloat(style.borderTopWidth),
      radius: parseFloat(style.borderTopLeftRadius),
      overflow: style.overflow,
    };
  });
  assert.equal(viewportStyle.gap, 0, 'Both feeds share one viewport without an inner gap');
  assert.ok(
    viewportStyle.border > 0 && viewportStyle.radius > 0,
    'Only the integrated outer viewport draws a rounded outline',
  );
  assert.equal(viewportStyle.overflow, 'hidden');
  const lensStyles = await second.locator('.camera-preview').evaluateAll((elements) =>
    elements.map((element) => {
      const style = getComputedStyle(element);
      return {
        border: parseFloat(style.borderTopWidth),
        radius: parseFloat(style.borderTopLeftRadius),
        background: style.backgroundColor,
        image: style.backgroundImage,
      };
    }),
  );
  assert.deepEqual(
    lensStyles,
    [
      { border: 0, radius: 0, background: 'rgba(0, 0, 0, 0)', image: 'none' },
      { border: 0, radius: 0, background: 'rgba(0, 0, 0, 0)', image: 'none' },
    ],
    'Inner lens regions must not render separate preview boxes',
  );
  assert.deepEqual(
    await second.locator('video').evaluateAll((videos) => videos.map((video) => video.controls)),
    [false, false],
  );
  assert.equal(await first.locator('video').evaluate((video) => video.controls), true);
  const upper = await previews[0].boundingBox(),
    lower = await previews[1].boundingBox();
  assert.ok(
    Math.abs(lower.y - (upper.y + upper.height)) <= 1,
    'Upper and lower feeds must meet at one continuous seam',
  );
  if (process.env.MIHOME_CAMERA_SCREENSHOT)
    await page.screenshot({ path: process.env.MIHOME_CAMERA_SCREENSHOT, fullPage: true });
  if (process.env.MIHOME_CAMERA_FOCUSED_SCREENSHOT)
    await second
      .locator('.camera-controls')
      .screenshot({ path: process.env.MIHOME_CAMERA_FOCUSED_SCREENSHOT });
  assert.equal(await second.getByRole('group', { name: '画面清晰度' }).count(), 1);
  assert.equal(
    await first.getByRole('button', { name: '原画', exact: true }).getAttribute('aria-pressed'),
    'true',
  );
  await first.getByRole('button', { name: '查看画面', exact: true }).click();
  await page.waitForFunction(() => window.cameraFixture.starts.length === 1);
  assert.deepEqual(await page.evaluate(() => window.cameraFixture.starts[0]), [
    '客厅摄像头',
    'full',
    'primary',
    'fixture-home',
  ]);
  await second.getByRole('button', { name: '查看画面', exact: true }).click();
  await page.waitForFunction(() => window.cameraFixture.starts.length === 3);
  assert.equal(
    await second.locator('.camera-placeholder').count(),
    1,
    'Both connecting feeds share a single loading indicator',
  );
  assert.deepEqual(await page.evaluate(() => window.cameraFixture.starts.slice(1)), [
    ['庭院摄像头', 'full', 'primary', 'fixture-home'],
    ['庭院摄像头', 'full', 'secondary', 'fixture-home'],
  ]);
  await first.getByRole('button', { name: '停止观看', exact: true }).click();
  await page.waitForFunction(() =>
    window.cameraFixture.cancels.some(([did]) => did === '客厅摄像头'),
  );
  assert.equal(await second.getByRole('button', { name: '停止观看', exact: true }).count(), 1);
  await page.evaluate(() =>
    window.cameraFixture.pending[0].resolve({
      id: 'stale-session',
      url: 'mihome-camera://stream/stale/video.mp4',
    }),
  );
  await page.waitForFunction(() => window.cameraFixture.stops.includes('stale-session'));
  assert.equal(await first.locator('video[src]').count(), 0);
  await page.evaluate(() =>
    window.cameraFixture.pending[1].resolve({
      id: 'primary-session',
      url: 'mihome-camera://stream/primary-fixture/video.mp4',
      ptz: true,
      homePosition: true,
    }),
  );
  const primaryVideo = second.locator('video').first();
  await primaryVideo.waitFor({ state: 'attached' });
  await page.waitForFunction(
    () => document.querySelectorAll('.security-camera-card video[src]').length === 1,
  );
  await primaryVideo.evaluate((video) => {
    Object.defineProperty(video, 'currentSrc', {
      configurable: true,
      get: () => video.getAttribute('src') || '',
    });
    video.dispatchEvent(new Event('playing'));
  });
  await second.locator('.camera-preview.playing').waitFor();
  assert.equal(
    await primaryVideo.isVisible(),
    false,
    'The first ready lens waits briefly for the paired first frame',
  );
  await page.evaluate(() => window.cameraFixture.pending[2].reject(new Error('fixture offline')));
  await second.locator('.camera-preview.error').waitFor();
  assert.ok(await primaryVideo.isVisible(), 'A failed sibling releases the ready picture');
  assert.equal(
    await second.locator('.camera-placeholder').count(),
    1,
    'Only the failed secondary lens shows a status while primary plays',
  );
  assert.equal(
    await second.locator('.camera-preview.playing').count(),
    1,
    'A failed secondary stream must preserve primary playback',
  );
  assert.equal(await second.locator('.camera-pan-tilt').count(), 1);
  const homePosition = second.getByRole('button', { name: '恢复米家默认位置', exact: true });
  await homePosition.click();
  await page.waitForFunction(() => window.cameraFixture.homes.length === 1);
  assert.equal(await homePosition.isDisabled(), true);
  assert.equal(await second.getByRole('button', { name: '向左', exact: true }).isDisabled(), true);
  await homePosition.evaluate((button) => button.click());
  assert.equal(
    await page.evaluate(
      () => window.cameraFixture.moves.filter((args) => args[1] === 'home').length,
    ),
    1,
  );
  await page.evaluate(() => window.cameraFixture.homes[0].resolve());
  await page.waitForFunction(
    () => !document.querySelector('[aria-label="恢复米家默认位置"]').disabled,
  );
  await second.getByRole('button', { name: '全屏', exact: true }).click();
  await page.waitForFunction(() => document.fullscreenElement?.classList.contains('camera-frames'));
  assert.equal(await page.locator('.camera-frames:fullscreen video').count(), 2);
  const fullscreenBoxes = await page
    .locator('.camera-frames:fullscreen .camera-preview')
    .evaluateAll((elements) =>
      elements.map((element) => {
        const { y, height } = element.getBoundingClientRect();
        return { y, height };
      }),
    );
  assert.ok(
    Math.abs(fullscreenBoxes[1].y - (fullscreenBoxes[0].y + fullscreenBoxes[0].height)) <= 1,
    'Fullscreen keeps both feeds contiguous inside one viewport',
  );
  assert.equal(
    await page
      .locator('.camera-frames:fullscreen')
      .evaluate((element) => parseFloat(getComputedStyle(element).paddingTop)),
    0,
  );
  await second.getByRole('button', { name: '退出全屏', exact: true }).click();
  await second.locator('.camera-preview').nth(1).getByRole('button', { name: '重新连接' }).click();
  await page.waitForFunction(() => window.cameraFixture.starts.length === 4);
  assert.deepEqual(await page.evaluate(() => window.cameraFixture.starts[3]), [
    '庭院摄像头',
    'full',
    'secondary',
    'fixture-home',
  ]);
  assert.equal(await second.locator('.camera-preview.connecting').count(), 1);
  assert.equal(await second.locator('.camera-preview.playing').count(), 1);
  assert.ok(await primaryVideo.isVisible(), 'Retrying the second lens keeps the first visible');
  await second.getByRole('button', { name: '高清', exact: true }).click();
  await page.waitForFunction(() => window.cameraFixture.starts.length === 6);
  assert.deepEqual(await page.evaluate(() => window.cameraFixture.starts.slice(4)), [
    ['庭院摄像头', 'hd', 'primary', 'fixture-home'],
    ['庭院摄像头', 'hd', 'secondary', 'fixture-home'],
  ]);
  await page.waitForFunction(() => window.cameraFixture.stops.includes('primary-session'));
  await page.evaluate(() =>
    window.cameraFixture.pending[3].resolve({
      id: 'stale-secondary',
      url: 'mihome-camera://stream/stale-secondary/video.mp4',
    }),
  );
  await page.waitForFunction(() => window.cameraFixture.stops.includes('stale-secondary'));
  await second.getByRole('button', { name: '停止观看', exact: true }).click();
  await second.getByRole('button', { name: '查看画面', exact: true }).waitFor();
  assert.equal(await second.locator('.camera-preview.idle').count(), 2);
  await page.evaluate(() => {
    window.cameraFixture.pending[4].resolve({
      id: 'stopped-primary',
      url: 'mihome-camera://stream/stopped-primary/video.mp4',
    });
    window.cameraFixture.pending[5].resolve({
      id: 'stopped-secondary',
      url: 'mihome-camera://stream/stopped-secondary/video.mp4',
    });
  });
  await page.waitForFunction(() =>
    ['stopped-primary', 'stopped-secondary'].every((id) => window.cameraFixture.stops.includes(id)),
  );
  await second.getByRole('button', { name: '查看画面', exact: true }).click();
  await page.waitForFunction(() => window.cameraFixture.starts.length === 8);
  const beforeLeave = await page.evaluate(() =>
    ['primary', 'secondary'].map(
      (lens) =>
        window.cameraFixture.cancels.filter(
          ([did, value]) => did === '庭院摄像头' && value === lens,
        ).length,
    ),
  );
  await page
    .locator('.sidebar .nav-item')
    .filter({ hasText: /^首页$/ })
    .click();
  await page.waitForFunction(
    (before) =>
      ['primary', 'secondary'].every(
        (lens, index) =>
          window.cameraFixture.cancels.filter(
            ([did, value]) => did === '庭院摄像头' && value === lens,
          ).length > before[index],
      ),
    beforeLeave,
  );
  await page.evaluate(() => {
    window.cameraFixture.pending[6].resolve({
      id: 'late-primary',
      url: 'mihome-camera://stream/late-primary/video.mp4',
    });
    window.cameraFixture.pending[7].resolve({
      id: 'late-secondary',
      url: 'mihome-camera://stream/late-secondary/video.mp4',
    });
  });
  await page.waitForFunction(() =>
    ['late-primary', 'late-secondary'].every((id) => window.cameraFixture.stops.includes(id)),
  );
  await page
    .locator('.sidebar .nav-item')
    .filter({ hasText: /^安防$/ })
    .click();
  const reopened = page.locator('.security-camera-card').nth(1);
  await reopened.getByRole('button', { name: '查看画面', exact: true }).click();
  await page.waitForFunction(() => window.cameraFixture.starts.length === 10);
  await page.evaluate(() => {
    for (const [index, lens] of ['primary', 'secondary'].entries()) {
      window.cameraFixture.pending[8 + index].resolve({
        id: `reopen-${lens}`,
        url: `mihome-camera://stream/reopen-${lens}/video.mp4`,
      });
    }
  });
  await page.waitForFunction(
    () => document.querySelectorAll('.security-camera-card video[src]').length === 2,
  );
  await reopened.locator('video').evaluateAll((videos) => {
    for (const video of videos) {
      Object.defineProperty(video, 'currentSrc', {
        configurable: true,
        get: () => video.getAttribute('src') || '',
      });
      video.dispatchEvent(new Event('playing'));
    }
    window.cameraFixture.oldVideo = videos[0];
    videos[0].play = () =>
      new Promise((_resolve, reject) => {
        window.cameraFixture.rejectOldPlay = reject;
      });
    videos[0].dispatchEvent(new Event('loadeddata'));
  });
  await reopened.getByRole('button', { name: '高清', exact: true }).click();
  await page.waitForFunction(() => window.cameraFixture.starts.length === 12);
  await page.evaluate(() => {
    for (const [index, lens] of ['primary', 'secondary'].entries()) {
      window.cameraFixture.pending[10 + index].resolve({
        id: `fresh-${lens}`,
        url: `mihome-camera://stream/fresh-${lens}/video.mp4`,
      });
    }
  });
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.security-camera-card video[src]')].every((video) =>
      video.getAttribute('src').includes('fresh-'),
    ),
  );
  await reopened.locator('video').evaluateAll((videos) => {
    for (const video of videos) {
      Object.defineProperty(video, 'currentSrc', {
        configurable: true,
        get: () => video.getAttribute('src') || '',
      });
      video.dispatchEvent(new Event('playing'));
    }
    window.cameraFixture.rejectOldPlay(
      new DOMException('previous load was interrupted', 'AbortError'),
    );
  });
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  assert.equal(
    await reopened.locator('.camera-preview.playing').count(),
    2,
    'An old play rejection must not tear down either new lens',
  );
  await page.evaluate(() => window.cameraFixture.oldVideo.dispatchEvent(new Event('error')));
  assert.equal(
    await reopened.locator('.camera-preview.playing').count(),
    2,
    'A retired video element cannot fail the current connection',
  );
  for (let cycle = 0; cycle < 2; cycle++) {
    const before = await page.evaluate(() => window.cameraFixture.starts.length);
    await page
      .locator('.sidebar .nav-item')
      .filter({ hasText: /^首页$/ })
      .click();
    await page
      .locator('.sidebar .nav-item')
      .filter({ hasText: /^安防$/ })
      .click();
    const camera = page.locator('.security-camera-card').nth(1);
    assert.equal(await camera.locator('video').count(), 2);
    await camera.getByRole('button', { name: '查看画面', exact: true }).click();
    await page.waitForFunction((count) => window.cameraFixture.starts.length === count + 2, before);
    await page.evaluate(
      ({ before, cycle }) => {
        for (const [index, lens] of ['primary', 'secondary'].entries()) {
          window.cameraFixture.pending[before + index].resolve({
            id: `cycle-${cycle}-${lens}`,
            url: `mihome-camera://stream/cycle-${cycle}-${lens}/video.mp4`,
          });
        }
      },
      { before, cycle },
    );
    await page.waitForFunction(
      () => document.querySelectorAll('.security-camera-card video[src]').length === 2,
    );
    await camera.locator('video').evaluateAll((videos) => {
      for (const video of videos) {
        Object.defineProperty(video, 'currentSrc', {
          configurable: true,
          get: () => video.getAttribute('src') || '',
        });
      }
      videos[1].dispatchEvent(new Event('playing'));
    });
    await camera.locator('.camera-preview.playing').waitFor();
    const feeds = camera.locator('video');
    assert.equal(await feeds.nth(1).isVisible(), false);
    if (cycle === 1) {
      await feeds.nth(1).waitFor({ state: 'visible', timeout: 3000 });
      assert.equal(await feeds.first().isVisible(), false);
    }
    await feeds.first().dispatchEvent('playing');
    await feeds.first().waitFor({ state: 'visible' });
    assert.ok(await feeds.nth(1).isVisible());
    assert.equal(
      await camera.locator('.camera-preview.playing').count(),
      2,
      'Both lenses play after leaving and reopening the security page',
    );
  }
  assert.deepEqual(errors, []);
  console.log(
    'Camera UI passed: unified dual-lens viewport, contiguous full feeds, shared controls/fullscreen, independent failure/retry and stale-session cleanup.',
  );
} finally {
  await browser?.close();
  await server.close();
}
