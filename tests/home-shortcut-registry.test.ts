import test from 'node:test';
import assert from 'node:assert/strict';
import { HomeShortcutRegistry } from '../electron/home-shortcut-registry';
import {
  homeShortcutEntries,
  validateHomeActionShortcuts,
  MAX_HOME_SHORTCUTS,
  type HomeActionShortcut,
} from '../shared/home-actions';
import { validateSettings } from '../electron/validation';
import { mergeSettingsDraft } from '../shared/settings-draft';
import { defaultSettings } from '../shared/demo';

test('multiple household shortcuts round-trip, preserve other homes and accept legacy single entries', () => {
  const legacy = { shortcut: 'Ctrl+Alt+L', action: 'lights-off' as const };
  const rows = [legacy, { shortcut: 'Ctrl+Alt+P', action: 'scene' as const, sceneId: 'scene-a' }];
  const settings = validateSettings({ homeActionShortcuts: { a: legacy, b: rows, c: [] } });
  assert.deepEqual(settings.homeActionShortcuts, { a: legacy, b: rows, c: [] });
  assert.deepEqual(
    validateSettings(JSON.parse(JSON.stringify(settings))).homeActionShortcuts,
    settings.homeActionShortcuts,
  );
  assert.deepEqual(homeShortcutEntries(settings.homeActionShortcuts?.a), [legacy]);
  assert.deepEqual(homeShortcutEntries(settings.homeActionShortcuts?.c), []);
  assert.deepEqual(homeShortcutEntries(), []);
});
test('each home rejects duplicate aliases, tray conflicts and invalid rows while independent homes may reuse a key', () => {
  const row = { shortcut: 'Ctrl+Alt+L', action: 'lights-off' };
  for (const rows of [
    [row, { ...row, shortcut: 'alt+CONTROL+l' }],
    [null],
    [[row]],
    [{ action: 'scene', shortcut: 'Alt+S' }],
    Array.from({ length: MAX_HOME_SHORTCUTS + 1 }, () => row),
  ])
    assert.throws(() => validateHomeActionShortcuts({ a: rows }, ''));
  assert.throws(() => validateHomeActionShortcuts({ a: [row] }, 'Alt+Control+L'));
  assert.doesNotThrow(() => validateHomeActionShortcuts({ a: [row], b: [row] }, ''));
  assert.doesNotThrow(() =>
    validateHomeActionShortcuts(
      {
        a: [
          { ...row, shortcut: '' },
          { ...row, shortcut: '' },
        ],
      },
      '',
    ),
  );
});
test('registrations replace all old keys on configuration/home changes and stale callbacks never execute', () => {
  const callbacks = new Map<string, () => void>(),
    registered: string[] = [],
    removed: string[] = [],
    invoked: string[] = [];
  const registry = new HomeShortcutRegistry({
    register(key, fn) {
      registered.push(key);
      callbacks.set(key, fn);
      return true;
    },
    unregister: (key) => {
      removed.push(key);
    },
  });
  const rows = [
    { shortcut: 'Alt+L', action: 'lights-off' as const },
    { shortcut: 'Alt+P', action: 'scene' as const, sceneId: 'p' },
  ];
  const run = (row: HomeActionShortcut) => {
    invoked.push(row.shortcut);
  };
  registry.update('home-a', rows, run, () => assert.fail());
  callbacks.get('Alt+L')!();
  callbacks.get('Alt+P')!();
  assert.deepEqual(invoked, ['Alt+L', 'Alt+P']);
  const late = callbacks.get('Alt+L')!;
  registry.update('home-a', structuredClone(rows), run, () => assert.fail());
  assert.equal(registered.length, 2);
  registry.update('home-b', [rows[1]], run, () => assert.fail());
  assert.deepEqual(removed, ['Alt+L', 'Alt+P']);
  late();
  assert.equal(invoked.length, 2);
  registry.update('demo', [], run, () => assert.fail());
  callbacks.get('Alt+P')!();
  assert.equal(invoked.length, 2);
  assert.deepEqual(removed, ['Alt+L', 'Alt+P', 'Alt+P']);
});
test('an occupied or rejected shortcut does not prevent other rows registering and blank rows never register', () => {
  const callbacks = new Map<string, () => void>(),
    failures: string[] = [];
  const registry = new HomeShortcutRegistry({
    register(key, fn) {
      if (key === 'Alt+X') return false;
      if (key === 'Alt+Y') throw Error();
      callbacks.set(key, fn);
      return true;
    },
    unregister() {},
  });
  const rows = ['Alt+X', 'Alt+Y', '', 'Alt+Z'].map((shortcut) => ({
    shortcut,
    action: 'lights-off' as const,
  }));
  registry.update(
    'a',
    rows,
    () => {},
    (key) => failures.push(key),
  );
  assert.deepEqual(failures, ['Alt+X', 'Alt+Y']);
  assert.deepEqual([...callbacks.keys()], ['Alt+Z']);
});
test('multiple shortcut rows remain atomic within a home while independent home changes rebase', () => {
  const first = { shortcut: 'Alt+L', action: 'lights-off' as const };
  const base = { ...defaultSettings, homeActionShortcuts: { a: [first] } };
  const local = {
    ...base,
    homeActionShortcuts: {
      a: [first, { shortcut: 'Alt+S', action: 'scene' as const, sceneId: 's' }],
    },
  };
  const remote = {
    ...base,
    homeActionShortcuts: { a: [{ ...first, shortcut: 'Alt+K' }], b: [first] },
  };
  const merged = mergeSettingsDraft(base, local, remote);
  assert.deepEqual(merged.settings.homeActionShortcuts, {
    a: local.homeActionShortcuts.a,
    b: [first],
  });
  assert.deepEqual(merged.conflicts, ['homeActionShortcuts.a']);
});
