import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { _electron } from 'playwright';
import { waitForSnapshot } from './snapshot-test-utils.mjs';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
assert.ok(process.env.MIHOME_TEST_DATA_DIR, 'Use an isolated confirmed read-only test profile');
const executable = process.argv.find((arg) => arg.startsWith('--executable='))?.slice(13);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const application = await _electron.launch({
  executablePath: executable ?? require('electron'),
  args: executable ? ['--tray'] : [project, '--tray'],
  cwd: project,
  env,
  timeout: 30000,
});
try {
  const page = await application.firstWindow();
  await waitForSnapshot(
    page,
    (snapshot) => snapshot.mode === 'live' && Boolean(snapshot.account),
    'confirmed speaker account',
  );
  const snapshot = await page.evaluate(() => window.mihome.refresh());
  const speaker = snapshot.devices.find(
    (device) => device.kind === 'speaker' && !/camera|doorbell|webcam/.test(device.model),
  );
  assert.ok(speaker, 'A real speaker must be present');
  const device = await page.evaluate((did) => window.mihome.getDevice(did), speaker.did);
  assert.ok(device.nowPlaying?.title, 'Current title was returned');
  assert.ok(device.nowPlaying?.artist, 'Current artist was returned');
  assert.equal(device.nowPlaying.stale, false);
  assert.ok(device.nowPlaying.updatedAt <= Date.now());
  assert.deepEqual(
    Object.keys(device.nowPlaying)
      .filter((key) => key !== 'cover')
      .sort(),
    ['artist', 'stale', 'title', 'updatedAt'],
  );
  const tray = application.windows().find((window) => window.url().endsWith('/tray.html'));
  assert.ok(tray);
  await tray.waitForSelector('.speaker-now-playing strong');
  await tray.waitForFunction(
    (title) => document.querySelector('.speaker-now-playing strong')?.textContent === title,
    device.nowPlaying.title,
  );
  assert.ok(
    (await tray.locator('.speaker-now-playing').innerText()).includes(device.nowPlaying.artist),
  );
  assert.equal(await tray.locator('.speaker-turntable').count(), 1);
  if (device.nowPlaying.cover) {
    assert.equal(new URL(device.nowPlaying.cover).protocol, 'https:');
    await tray.waitForFunction(() => !!document.querySelector('.speaker-record img')?.naturalWidth);
  }
  if (process.env.MIHOME_SCREENSHOTS_DIR) {
    await mkdir(process.env.MIHOME_SCREENSHOTS_DIR, { recursive: true });
    await tray.locator('.tray-speakers').screenshot({
      path: path.join(process.env.MIHOME_SCREENSHOTS_DIR, '真实音箱-当前歌名与歌手.png'),
    });
  }
  console.log(
    JSON.stringify({
      passed: true,
      realTrackTitle: true,
      realTrackArtist: true,
      realArtwork: Boolean(device.nowPlaying.cover),
      trayMatchesCurrentTrack: true,
      deviceWrites: 0,
    }),
  );
} finally {
  await application.close();
}
