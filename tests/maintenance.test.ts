import assert from 'node:assert/strict';
import test from 'node:test';
import { demoSnapshot } from '../shared/demo';
import { homeStatusTiles } from '../shared/home-status';
import { maintenanceRows } from '../shared/maintenance';
import type { Device, PropertyView } from '../shared/types';

const property = (
  name: string,
  value: number,
  status: PropertyView['status'] = 'ok',
): PropertyView => ({
  key: name,
  siid: 2,
  piid: 1,
  name,
  description: name,
  format: 'uint8',
  unit: 'percentage',
  access: ['read'],
  status,
  value,
});
const device = (did: string, properties: PropertyView[]): Device => ({
  did,
  name: did,
  model: 'lumi.sensor_switch.aq2',
  online: true,
  roomName: '',
  kind: 'switch',
  properties,
  actions: [],
});

test('Battery cards prioritize empty and low batteries while unreadable devices remain last', () => {
  const rows = maintenanceRows(
    [
      device('unknown', []),
      device('full', [property('battery-level', 90)]),
      device('unavailable', [property('battery-level', 1, 'unavailable')]),
      device('cached-low', [property('battery-level', 12, 'stale')]),
      device('empty', [property('battery-level', 0)]),
      device('voltage-only', [{ ...property('battery-voltage', 3), unit: 'volt' }]),
    ],
    true,
  );
  assert.deepEqual(
    rows.map((row) => row.device.did),
    ['empty', 'cached-low', 'full', 'unknown', 'unavailable', 'voltage-only'],
  );
});

test('Consumables prioritize the shortest remaining lifespan and omit duration readings', () => {
  const rows = maintenanceRows([
    device('time-only', [{ ...property('filter-left-time', 12), unit: 'hour' }]),
    device('healthy', [property('filter-life-level', 75)]),
    device('unknown', [property('filter-life-level', 2, 'unavailable')]),
    device('replace-soon', [
      property('brush-life-level', 62),
      { ...property('filter-used-time', 10), unit: 'hour' },
      property('mop-life-level', 8),
      { ...property('filter-remaining-life', 50), unit: 'day' },
    ]),
  ]);
  assert.deepEqual(
    rows.map((row) => row.device.did),
    ['replace-soon', 'healthy', 'time-only', 'unknown'],
  );
  assert.deepEqual(
    rows[0].properties.map((reading) => reading.name),
    ['mop-life-level', 'brush-life-level'],
  );
  assert.equal(rows[2].properties.length, 0);
});

test('Home status no longer includes the redundant consumable summary card', () => {
  const tiles = homeStatusTiles(demoSnapshot().devices);
  assert.equal(
    tiles.some((tile) => tile.key === 'consumables'),
    false,
  );
  assert.equal(
    tiles.some((tile) => tile.key === 'battery'),
    true,
  );
});
