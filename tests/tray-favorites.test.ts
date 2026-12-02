import assert from 'node:assert/strict';
import test from 'node:test';
import {
  trayFavoritesOrder,
  trayFavoritesOrderId,
  trayFavoriteDeviceOrder,
} from '../shared/tray-favorites';
import { ordered, orderScope } from '../shared/device-ui';
import { defaultSettings, demoSnapshot } from '../shared/demo';
import { validateSettings } from '../electron/validation';

test('tray favorites retain hidden device positions while allowing newly starred devices to move', () => {
  const saved = ['hidden-first', 'a', 'temporarily-unstarred', 'b'];
  const next = trayFavoritesOrder(saved, ['new', 'b', 'a']);
  assert.deepEqual(next, ['hidden-first', 'new', 'temporarily-unstarred', 'b', 'a']);
  assert.deepEqual(saved, ['hidden-first', 'a', 'temporarily-unstarred', 'b']);
  assert.deepEqual(
    ordered(['a', 'b', 'new', 'temporarily-unstarred'], next, (id) => id),
    ['new', 'temporarily-unstarred', 'b', 'a'],
  );
  assert.deepEqual(trayFavoritesOrder(next, ['a', 'b']), [
    'hidden-first',
    'new',
    'temporarily-unstarred',
    'a',
    'b',
  ]);
});

test('tray favorite scope isolates account, home, demo mode and the normal device list', () => {
  const live = { ...demoSnapshot(), mode: 'live' as const, account: { id: 'a', name: 'A' } };
  const scope = (state: typeof live) => orderScope(state, trayFavoritesOrderId(state.homeId));
  assert.notEqual(scope(live), orderScope(live));
  assert.notEqual(scope(live), scope({ ...live, homeId: 'another-home' }));
  assert.notEqual(scope(live), scope({ ...live, account: { id: 'b', name: 'B' } }));
  const demo = demoSnapshot();
  assert.notEqual(scope(live), orderScope(demo, trayFavoritesOrderId(demo.homeId)));
});

test('tray favorite order survives the existing settings backup format without altering main order', () => {
  const snapshot = demoSnapshot();
  const main = orderScope(snapshot);
  const tray = orderScope(snapshot, trayFavoritesOrderId(snapshot.homeId));
  const original = {
    ...defaultSettings,
    deviceOrders: { [main]: ['main-first', 'main-second'], [tray]: ['tray-second', 'tray-first'] },
  };
  const restored = validateSettings(JSON.parse(JSON.stringify(original)));
  assert.deepEqual(restored.deviceOrders[main], original.deviceOrders[main]);
  assert.deepEqual(restored.deviceOrders[tray], original.deviceOrders[tray]);
});
test('separate device ordering prefers its saved scope and migrates only devices from a combined layout', () => {
  const combined = ['scene:a', 'device:hidden', 'device:b', 'scene:b', 'device:a', 'device:b'];
  assert.deepEqual(trayFavoriteDeviceOrder(undefined, combined), ['hidden', 'b', 'a']);
  assert.deepEqual(trayFavoriteDeviceOrder(['a', 'b'], combined), ['a', 'b']);
  assert.deepEqual(trayFavoriteDeviceOrder([], combined), []);
  assert.deepEqual(trayFavoriteDeviceOrder(), []);
  assert.equal(combined[0], 'scene:a');
});
