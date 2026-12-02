import assert from 'node:assert/strict';
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import type { ShortcutDetails } from 'electron';
import {
  APP_ICON_FILE,
  APP_ID,
  desktopIconPath,
  refreshPinnedIcons,
  targetsExecutable,
} from '../electron/app-icons';
import { APP_VERSION } from '../shared/version';

test('Windows icons use a versioned file outside the application archive and retain AppID', async () => {
  assert.equal(APP_ICON_FILE, `app-icon-${APP_VERSION}.ico`);
  assert.equal(APP_ID, 'MiHome.Windows.Desktop');
  assert.equal(desktopIconPath(true, 'resources', 'dist'), path.join('resources', APP_ICON_FILE));
  assert.equal(desktopIconPath(false, 'resources', 'dist'), path.join('dist', APP_ICON_FILE));
  const manifest = JSON.parse(await readFile('package.json', 'utf8'));
  assert.deepEqual(
    manifest.build.extraResources.filter((entry: { from: string }) => entry.from.endsWith('.ico')),
    [{ from: `dist-electron/app-icon-${APP_VERSION}.ico`, to: `app-icon-${APP_VERSION}.ico` }],
  );
  const ico = await readFile('assets/icon.ico');
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
  const sizes = Array.from(
    { length: ico.readUInt16LE(4) },
    (_, index) => ico[6 + index * 16] || 256,
  );
  for (const size of [16, 24, 32, 48, 64, 128, 256]) assert.ok(sizes.includes(size));
});

test('Pinned icon refresh changes only links to this exact executable and preserves AppID and arguments', async () => {
  assert.ok(
    targetsExecutable(
      'D:/MiHome-Windows/MiHome-Windows.exe',
      'd:\\mihome-windows\\MiHome-Windows.exe',
    ),
  );
  assert.equal(
    targetsExecutable(
      'E:/MiHome-Windows/MiHome-Windows.exe',
      'D:/MiHome-Windows/MiHome-Windows.exe',
    ),
    false,
  );
  assert.equal(
    targetsExecutable('MiHome-Windows.exe', 'D:/MiHome-Windows/MiHome-Windows.exe'),
    false,
  );
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mihome-pin-fixture-'));
  const executable = 'D:\\MiHome-Windows\\MiHome-Windows.exe';
  const icon = `D:\\MiHome-Windows\\resources\\${APP_ICON_FILE}`;
  const own = path.join(directory, 'Own.lnk');
  const unrelated = path.join(directory, 'Other.lnk');
  const old: ShortcutDetails = {
    target: executable,
    args: '--start-minimized',
    appUserModelId: APP_ID,
    description: 'Keep description',
    icon: executable,
    iconIndex: 0,
  };
  const links = new Map<string, ShortcutDetails>([
    [own, old],
    [unrelated, { target: 'E:\\MiHome-Windows\\MiHome-Windows.exe', appUserModelId: 'other-app' }],
  ]);
  const updates: string[] = [];
  try {
    await writeFile(own, 'fixture only');
    await writeFile(unrelated, 'fixture only');
    const shell = {
      readShortcutLink: (file: string) => structuredClone(links.get(file)!),
      writeShortcutLink: (file: string, _operation: 'update', details: ShortcutDetails) => {
        updates.push(file);
        links.set(file, structuredClone(details));
        return true;
      },
    };
    assert.equal(await refreshPinnedIcons(shell, directory, executable, icon), 1);
    assert.deepEqual(updates, [own]);
    assert.deepEqual(links.get(own), { ...old, icon, iconIndex: 0 });
    assert.equal(links.get(unrelated)!.appUserModelId, 'other-app');
    assert.equal(await refreshPinnedIcons(shell, directory, executable, icon), 0);
  } finally {
    await unlink(own);
    await unlink(unrelated);
    await rmdir(directory);
  }
});
