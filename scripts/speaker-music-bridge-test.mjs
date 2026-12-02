import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
const { releaseVersion } = JSON.parse(
  await readFile(new URL('../package.json', import.meta.url), 'utf8'),
);
export async function testMusicBridge(application, tray, screenshots) {
  const snapshot = await tray.evaluate(() => window.mihome.bootstrap());
  assert.equal(snapshot.mode, 'demo', 'Music write smoke must only run in demo');
  const id = await (await application.browserWindow(tray)).evaluate((w) => w.id);
  await application.evaluate(({ BrowserWindow }, id) => {
    const window = BrowserWindow.fromId(id);
    window.show();
    window.focus();
  }, id);
  const width = await application.evaluate(
    ({ BrowserWindow }, id) => BrowserWindow.fromId(id).getBounds().width,
    id,
  );
  const before = structuredClone(snapshot.devices);
  await tray.getByRole('button', { name: '打开音乐与歌单', exact: true }).click();
  const drawer = tray.getByLabel('音乐与歌单', { exact: true });
  await drawer.locator('.music-song').first().waitFor();
  assert.deepEqual((await tray.evaluate(() => window.mihome.bootstrap())).devices, before);
  await tray.waitForFunction(() => {
    const main = document.querySelector('.main-shell').getBoundingClientRect(),
      drawer = document.querySelector('.speaker-music-drawer').getBoundingClientRect();
    return drawer.left >= main.right - 2;
  });
  const expanded = await application.evaluate(
    ({ BrowserWindow }, id) => BrowserWindow.fromId(id).getBounds().width,
    id,
  );
  assert.ok(expanded > width + 200);
  await drawer.getByRole('button', { name: '我的歌单' }).click();
  await drawer.getByRole('button', { name: /晚间轻听/ }).click();
  await drawer.getByRole('button', { name: '播放 月色微风 示例歌手', exact: true }).click();
  await tray.waitForFunction(() =>
    document.querySelector('.speaker-track-text strong')?.textContent?.includes('月色微风'),
  );
  const progress = tray.getByRole('slider', { name: '播放进度', exact: true });
  await progress.focus();
  await progress.press('ArrowRight');
  await tray.waitForFunction(async () => {
    const snapshot = await window.mihome.bootstrap();
    return snapshot.devices.find((d) => d.kind === 'speaker')?.nowPlaying?.position >= 1000;
  });
  await drawer.getByRole('button', { name: '单曲循环', exact: true }).click();
  await drawer.getByRole('button', { name: '单曲循环', exact: true }).waitFor({ state: 'visible' });
  await tray.waitForFunction(
    () =>
      document.querySelector('.music-modes button:nth-child(2)')?.getAttribute('aria-pressed') ===
      'true',
  );
  await tray.waitForTimeout(300);
  await tray.screenshot({ path: path.join(screenshots, '音箱-唱片入口与歌单播放.png') });
  await drawer.getByRole('button', { name: '关闭音乐菜单' }).click();
  await drawer.waitFor({ state: 'hidden' });
  for (let attempt = 0; attempt < 30; attempt++) {
    const size = await application.evaluate(
      ({ BrowserWindow }, id) => BrowserWindow.fromId(id).getBounds().width,
      id,
    );
    if (Math.abs(size - width) < 3) break;
    await tray.waitForTimeout(50);
  }
  console.log(
    JSON.stringify({
      speakerMusicBridge: true,
      readOnlyOpen: true,
      nativeTrayExpanded: true,
      demoSongSelection: true,
      demoModeConfirmed: true,
      demoProgressSeek: true,
      version: releaseVersion,
    }),
  );
}
