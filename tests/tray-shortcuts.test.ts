import assert from 'node:assert/strict';
import test from 'node:test';
import { trayShortcuts, trayShortcutsOrder, trayShortcutsOrderId } from '../shared/tray-shortcuts';
import type { Device, Scene } from '../shared/types';
import { orderScope } from '../shared/device-ui';
import { demoSnapshot } from '../shared/demo';

const device = (did: string) => ({ did, name: did }) as Device;
const scene = (id: string) => ({ id, name: id }) as Scene;
const keys = (items: ReturnType<typeof trayShortcuts>) => items.map((item) => item.key);

test('mixed shortcuts migrate the previous device order and keep scene/device ids separate', () => {
  const result = trayShortcuts([device('same'), device('b')], [scene('same')], undefined, [
    'b',
    'same',
  ]);
  assert.deepEqual(keys(result), ['scene:same', 'device:b', 'device:same']);
  assert.equal(result[0].kind, 'scene');
  assert.equal(result[1].kind, 'device');
});

test('devices and scenes can be interleaved without changing incoming lists', () => {
  const devices = [device('a'), device('b')];
  const scenes = [scene('s1'), scene('s2')];
  const order = ['device:b', 'scene:s1', 'device:a', 'scene:s2'];
  assert.deepEqual(keys(trayShortcuts(devices, scenes, order)), order);
  assert.deepEqual(
    devices.map((item) => item.did),
    ['a', 'b'],
  );
  assert.deepEqual(
    scenes.map((item) => item.id),
    ['s1', 's2'],
  );
});

test('hidden scene/device positions survive mixed sorting and new shortcuts append safely', () => {
  const previous = ['scene:hidden', 'device:a', 'device:hidden', 'scene:b'];
  const next = trayShortcutsOrder(previous, ['scene:new', 'scene:b', 'device:a']);
  assert.deepEqual(next, ['scene:hidden', 'scene:new', 'device:hidden', 'scene:b', 'device:a']);
  assert.deepEqual(trayShortcutsOrder(next, ['device:a', 'scene:b']), [
    'scene:hidden',
    'scene:new',
    'device:hidden',
    'device:a',
    'scene:b',
  ]);
  assert.deepEqual(
    keys(
      trayShortcuts(
        [device('a'), device('hidden')],
        [scene('hidden'), scene('b'), scene('new')],
        next,
      ),
    ),
    next,
  );
});

test('shortcut order scopes isolate account, home, demo and the earlier favorite scope', () => {
  const state = demoSnapshot();
  const live = { ...state, mode: 'live' as const, account: { id: 'account-a', name: 'A' } };
  const scope = (snapshot: typeof live) =>
    orderScope(snapshot, trayShortcutsOrderId(snapshot.homeId));
  assert.notEqual(scope(live), scope({ ...live, homeId: 'home-b' }));
  assert.notEqual(scope(live), scope({ ...live, account: { id: 'account-b', name: 'B' } }));
  assert.notEqual(scope(live), orderScope(state, trayShortcutsOrderId(state.homeId)));
  assert.notEqual(scope(live), orderScope(live, JSON.stringify(['tray-favorites', live.homeId])));
});
