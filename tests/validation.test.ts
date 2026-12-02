import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateProperty, validateSettings } from '../electron/validation';
import { demoSnapshot, defaultSettings } from '../shared/demo';
test('device values reject NaN, invalid steps and read-only writes', () => {
  const s = demoSnapshot();
  const p = s.devices[1].properties[1];
  validateProperty(p, 24.5);
  for (const n of [NaN, Infinity, 31, 24.2]) assert.throws(() => validateProperty(p, n));
  assert.throws(() => validateProperty(s.devices[5].properties[0], 22));
});
test('boolean and enum inputs preserve types', () => {
  const s = demoSnapshot();
  assert.throws(() => validateProperty(s.devices[0].properties[0], 1));
  assert.throws(() => validateProperty(s.devices[1].properties[2], 99));
  validateProperty(s.devices[1].properties[2], 2);
});
test('backup allowlist strips credentials and validates settings', () => {
  const s = validateSettings({
    ...defaultSettings,
    auth: { serviceToken: 'secret' },
    password: 'secret',
  });
  assert.equal('auth' in s, false);
  assert.equal('password' in s, false);
  assert.throws(() => validateSettings({ ...defaultSettings, zoom: Infinity }));
  assert.throws(() => validateSettings({ ...defaultSettings, region: 'us' }));
});

test('room and status orders round-trip by account and home and old settings receive empty defaults', () => {
  const a = JSON.stringify(['account-a', 'home-a']),
    b = JSON.stringify(['account-b', 'home-a']);
  const input = {
    roomOrders: { [a]: ['id-a', 'id-a', 'id-b'], [b]: ['id-b', 'id-a'] },
    statusOrders: { [a]: ['dust', 'pm2.5'] },
  };
  const saved = validateSettings(JSON.parse(JSON.stringify(input)));
  assert.deepEqual(saved.roomOrders[a], ['id-a', 'id-b']);
  assert.deepEqual(saved.roomOrders[b], ['id-b', 'id-a']);
  assert.deepEqual(saved.statusOrders[a], ['dust', 'pm2.5']);
  assert.deepEqual(validateSettings({}).roomOrders, {});
  assert.deepEqual(validateSettings({}).statusOrders, {});
  for (const key of ['roomOrders', 'statusOrders', 'traySceneIds', 'energyOrders']) {
    assert.throws(() => validateSettings({ [key]: { [a]: [''] } }));
    assert.throws(() => validateSettings({ [key]: JSON.parse('{"__proto__":["x"]}') }));
    assert.throws(() => validateSettings({ [key]: { [a]: Array(2001).fill('x') } }));
  }
});

test('energy order persists independently for each account/home and receives a compatible default', () => {
  const a = JSON.stringify(['account-a', 'home-a']);
  const b = JSON.stringify(['account-a', 'home-b']);
  const saved = validateSettings({ energyOrders: { [a]: ['b', 'a', 'b'], [b]: ['a', 'b'] } });
  assert.deepEqual(saved.energyOrders, { [a]: ['b', 'a'], [b]: ['a', 'b'] });
  assert.deepEqual(
    validateSettings(JSON.parse(JSON.stringify(saved))).energyOrders,
    saved.energyOrders,
  );
  assert.deepEqual(validateSettings({}).energyOrders, {});
});

test('tray scene selections distinguish all from none and survive backup by home', () => {
  const a = JSON.stringify(['a', 'home-a']),
    b = JSON.stringify(['a', 'home-b']);
  const s = validateSettings({ traySceneIds: { [a]: [], [b]: ['scene-1', 'scene-1'] } });
  assert.deepEqual(s.traySceneIds[a], []);
  assert.deepEqual(s.traySceneIds[b], ['scene-1']);
  assert.equal(s.traySceneIds['other-home'], undefined);
  assert.deepEqual(validateSettings(JSON.parse(JSON.stringify(s))).traySceneIds, s.traySceneIds);
});
test('Mixed tray order and columns survive settings backup, with separate account/home scopes', () => {
  const a = JSON.stringify(['a', ['tray-shortcuts', 'home-a']]),
    b = JSON.stringify(['b', ['tray-shortcuts', 'home-a']]);
  const saved = validateSettings({
    trayShortcutOrders: {
      [a]: ['device:same', 'scene:same', 'device:same'],
      [b]: ['scene:same', 'device:same'],
    },
    trayColumns: 1,
  });
  assert.deepEqual(saved.trayShortcutOrders[a], ['device:same', 'scene:same']);
  assert.deepEqual(saved.trayShortcutOrders[b], ['scene:same', 'device:same']);
  assert.deepEqual(validateSettings(JSON.parse(JSON.stringify(saved))), saved);
  assert.equal(validateSettings({}).trayColumns, 2);
  assert.deepEqual(validateSettings({}).trayShortcutOrders, {});
  for (const value of [0, 3, '1', null])
    assert.throws(() => validateSettings({ trayColumns: value }));
  for (const ids of [['unknown:a'], ['device:'], ['scene:a\n'], ['device:' + 'a'.repeat(201)]])
    assert.throws(() => validateSettings({ trayShortcutOrders: { scope: ids } }));
  assert.throws(() =>
    validateSettings({ trayShortcutOrders: JSON.parse('{"__proto__":["device:a"]}') }),
  );
});
