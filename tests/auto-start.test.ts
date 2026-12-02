import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyAutoStartPreference,
  initializeAutoStartPreference,
  type StartupContext,
  type StartupItem,
  type StartupSystem,
} from '../electron/auto-start';
import { defaultSettings } from '../shared/demo';
import type { Settings } from '../shared/types';

const executable = 'C:\\Users\\Fixture\\Programs\\MiHome-Windows\\MiHome-Windows.exe';
const context: StartupContext = { platform: 'win32', executable };
const item = (changes: Partial<StartupItem> = {}): StartupItem => ({
  name: 'MiHome-Windows',
  path: executable,
  args: [],
  scope: 'user',
  enabled: true,
  ...changes,
});

function fixture(items: StartupItem[] = []) {
  const queries: Parameters<StartupSystem['getLoginItemSettings']>[0][] = [];
  const writes: Parameters<StartupSystem['setLoginItemSettings']>[0][] = [];
  const saved: Settings[] = [];
  const system: StartupSystem = {
    getLoginItemSettings: (query) => {
      queries.push(query);
      return { launchItems: items };
    },
    setLoginItemSettings: (value) => {
      writes.push(value);
    },
  };
  const save = async (value: Settings) => {
    saved.push(value);
  };
  return { system, queries, writes, saved, save };
}

test('first-run upgrade adopts and preserves the enabled legacy command without arguments', async () => {
  const f = fixture([item()]);
  assert.equal(await initializeAutoStartPreference(f.system, context, false, f.save), true);
  assert.deepEqual(f.queries, [{ path: executable, args: [] }]);
  assert.equal(f.saved[0].autoStart, true);
  applyAutoStartPreference(f.system, context, f.saved[0].autoStart);
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.saved[0], { ...defaultSettings, autoStart: true });
});

test('path-only launchItems query also recognizes the minimized variant', async () => {
  const f = fixture([item({ args: ['--start-minimized'] })]);
  await initializeAutoStartPreference(f.system, context, false, f.save);
  assert.equal(f.saved[0].autoStart, true);
  assert.deepEqual(f.queries[0], { path: executable, args: [] });
  applyAutoStartPreference(f.system, context, true);
  assert.deepEqual(f.writes, []);
});

test('Windows-disabled own entry remains disabled and is not rewritten on first run', async () => {
  const f = fixture([item({ enabled: false })]);
  await initializeAutoStartPreference(f.system, context, false, f.save);
  assert.equal(f.saved[0].autoStart, false);
  applyAutoStartPreference(f.system, context, false);
  assert.deepEqual(f.writes, []);
});

test('fresh installation with no own item stays off without deleting a registry value', async () => {
  const f = fixture();
  await initializeAutoStartPreference(f.system, context, false, f.save);
  assert.equal(f.saved[0].autoStart, false);
  applyAutoStartPreference(f.system, context, false);
  assert.deepEqual(f.writes, []);
});

test('other installation paths, keys, machine entries and unexpected arguments are excluded', async () => {
  for (const other of [
    item({ path: 'C:\\OtherCopy\\MiHome-Windows.exe' }),
    item({ path: executable + '.bak' }),
    item({ name: 'MiHome.Windows.Desktop' }),
    item({ scope: 'machine' }),
    item({ args: ['--different-option'] }),
    item({ args: ['--start-minimized', '--different-option'] }),
    item({ path: 'MiHome-Windows.exe' }),
  ]) {
    const f = fixture([other]);
    await initializeAutoStartPreference(f.system, context, false, f.save);
    assert.equal(f.saved[0].autoStart, false);
    applyAutoStartPreference(f.system, context, false);
    assert.deepEqual(f.writes, []);
  }
});

test('Windows path and registry name matching is case-insensitive and normalizes separators', async () => {
  const f = fixture([
    item({ name: 'mihome-windows', path: executable.toLowerCase().replaceAll('\\', '/') }),
  ]);
  await initializeAutoStartPreference(f.system, context, false, f.save);
  assert.equal(f.saved[0].autoStart, true);
});

test('saved false is respected and only the matching own entry is disabled', async () => {
  const f = fixture([item()]);
  assert.equal(await initializeAutoStartPreference(f.system, context, true, f.save), false);
  assert.deepEqual(f.queries, []);
  assert.deepEqual(f.saved, []);
  applyAutoStartPreference(f.system, context, false);
  assert.deepEqual(f.writes, [
    { name: 'MiHome-Windows', path: executable, args: [], openAtLogin: false },
  ]);
});

test('saved true creates an explicitly named installed-executable entry when missing', async () => {
  const f = fixture();
  await initializeAutoStartPreference(f.system, context, true, f.save);
  assert.deepEqual(f.saved, []);
  applyAutoStartPreference(f.system, context, true);
  assert.deepEqual(f.writes, [
    { name: 'MiHome-Windows', path: executable, args: ['--start-minimized'], openAtLogin: true },
  ]);
});

test('explicitly re-enabling a disabled legacy entry retains its original arguments', () => {
  const f = fixture([item({ enabled: false })]);
  applyAutoStartPreference(f.system, context, true);
  assert.deepEqual(f.writes, [
    { name: 'MiHome-Windows', path: executable, args: [], openAtLogin: true },
  ]);
});

test('test data directories prohibit all real system reads and writes, even with saved settings', async () => {
  const isolated = { ...context, testDataDirectory: 'C:\\IsolatedTestData' };
  const system: StartupSystem = {
    getLoginItemSettings: () => {
      throw new Error('test must not read startup state');
    },
    setLoginItemSettings: () => {
      throw new Error('test must not mutate startup state');
    },
  };
  let saves = 0;
  for (const existing of [false, true]) {
    assert.equal(
      await initializeAutoStartPreference(system, isolated, existing, async () => {
        saves++;
      }),
      false,
    );
    applyAutoStartPreference(system, isolated, true);
    applyAutoStartPreference(system, isolated, false);
  }
  assert.equal(saves, 0);
});

test('non-Windows runs do not read or write Windows startup state', async () => {
  const f = fixture([item()]);
  const linux: StartupContext = { ...context, platform: 'linux' };
  await initializeAutoStartPreference(f.system, linux, false, f.save);
  applyAutoStartPreference(f.system, linux, true);
  assert.deepEqual(f.queries, []);
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.saved, []);
});

test('failed initialization persistence does not alter the system startup entry', async () => {
  const f = fixture([item()]);
  await assert.rejects(
    initializeAutoStartPreference(f.system, context, false, async () => {
      throw new Error('offline write failure');
    }),
    /offline write failure/,
  );
  assert.deepEqual(f.writes, []);
});
