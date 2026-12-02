import assert from 'node:assert/strict';
import test from 'node:test';
import { readDeviceHistory } from '../electron/device-history';
import type {
  DeviceSpec,
  MijiaClient,
  PropertyHistoryQuery,
  EventHistoryQuery,
} from '../electron/protocol';
import type { Device } from '../shared/types';

const now = 1800000000000;
const device: Device = {
  did: 'door-1',
  name: '门窗',
  model: 'fixture.sensor.door',
  homeId: 'home-a',
  kind: 'sensor',
  online: false,
  roomName: '客厅',
  properties: [],
  actions: [],
};
const spec: DeviceSpec = {
  model: device.model,
  specType: 'fixture',
  description: '门窗',
  actions: [],
  properties: [
    {
      key: '2.1',
      siid: 2,
      piid: 1,
      name: 'contact-state',
      description: '门窗状态',
      service: 'contact-sensor',
      serviceDescription: '门窗传感器',
      format: 'uint8',
      access: ['read', 'notify'],
      values: [
        { value: 7, description: 'Open' },
        { value: 3, description: 'Closed' },
      ],
    },
    {
      key: '2.2',
      siid: 2,
      piid: 2,
      name: 'token',
      description: '密钥',
      service: 'contact-sensor',
      serviceDescription: '门窗传感器',
      format: 'string',
      access: ['read'],
    },
  ],
  events: [
    {
      siid: 2,
      eiid: 1,
      name: 'opened',
      description: '打开',
      service: 'contact-sensor',
      serviceDescription: '门窗传感器',
      arguments: [],
    },
  ],
};
function clientFixture() {
  let account = 'account-a';
  const properties: PropertyHistoryQuery[] = [],
    events: EventHistoryQuery[] = [];
  const client = {
    accountKey: () => account,
    getPropertyHistory: async (query: PropertyHistoryQuery) => {
      properties.push(query);
      return [
        { at: now - 3000, value: 7 },
        { at: now - 2000, value: 3 },
        { at: now - 2000, value: 3 },
        { at: now - 1000, value: 99 },
        { at: now + 1, value: 7 },
      ];
    },
    getEventHistory: async (query: EventHistoryQuery) => {
      events.push(query);
      return { records: [{ at: now - 500 }], truncated: false };
    },
  };
  return {
    client: client as unknown as MijiaClient,
    properties,
    events,
    setAccount: (value: string) => {
      account = value;
    },
  };
}

test('offline door records use declared enums, stay latest first, and never query credential fields', async () => {
  const { client, properties, events } = clientFixture();
  const result = await readDeviceHistory(client, device, spec, 7, now);
  assert.equal(result.status, 'available');
  assert.deepEqual(
    result.records.map((row) => row.label),
    ['门窗已打开', '未知状态', '门窗已关闭', '门窗已打开'],
  );
  assert.equal(properties.length, 1);
  assert.equal(properties[0].piid, 1);
  assert.equal(properties[0].start, now - 7 * 86400_000);
  assert.equal(events[0].eiid, 1);
  assert.ok(!JSON.stringify(result).includes('token'));
});

test('smart switch power and declared click events remain separate and numeric enums are not guessed', async () => {
  const { client } = clientFixture();
  const switchDevice = { ...device, kind: 'switch' as const, model: 'fixture.switch.one' };
  const switchSpec: DeviceSpec = {
    ...spec,
    model: switchDevice.model,
    properties: [
      {
        ...spec.properties[0],
        name: 'on',
        service: 'switch',
        values: [
          { value: 7, description: 'On' },
          { value: 3, description: 'Off' },
        ],
      },
    ],
    events: [{ ...spec.events![0], name: 'double-click', service: 'switch', description: '双击' }],
  };
  const result = await readDeviceHistory(client, switchDevice, switchSpec, 1, now);
  assert.deepEqual(
    result.records.map((row) => row.label),
    ['双击', '未知状态', '已关闭', '已开启'],
  );
  assert.deepEqual(
    result.records.map((row) => row.kind),
    ['event', 'state', 'state', 'state'],
  );
});

test('unsupported keys, invalid ranges, model mismatch, and no account never cause history IO', async () => {
  const { client, properties, events, setAccount } = clientFixture();
  assert.equal(
    (
      await readDeviceHistory(
        client,
        device,
        { ...spec, properties: [spec.properties[1]], events: [] },
        1,
        now,
      )
    ).status,
    'unsupported',
  );
  for (const days of [0, 2, 90, NaN])
    await assert.rejects(readDeviceHistory(client, device, spec, days, now));
  await assert.rejects(readDeviceHistory(client, device, { ...spec, model: 'another' }, 1, now));
  setAccount('');
  await assert.rejects(readDeviceHistory(client, device, spec, 1, now));
  assert.equal(properties.length + events.length, 0);
});

test('an account or household change discards pending records and starts no later source', async () => {
  for (const change of ['account', 'home']) {
    const fixture = clientFixture();
    let release!: () => void;
    let current = true;
    fixture.client.getPropertyHistory = async () =>
      new Promise((resolve) => {
        release = () => resolve([{ at: now, value: 7 }]);
      });
    const pending = readDeviceHistory(
      fixture.client,
      device,
      { ...spec, events: [] },
      1,
      now,
      () => current,
    );
    if (change === 'account') fixture.setAccount('account-b');
    else current = false;
    release();
    await assert.rejects(pending, /变化|取消/);
  }
});

test('source caps, output caps, failures, and truncation are reported as partial without fake records', async () => {
  const { client } = clientFixture();
  let calls = 0;
  client.getPropertyHistory = async () => {
    calls++;
    return Array.from({ length: 2000 }, (_, i) => ({ at: now - i * 1000, value: 7 }));
  };
  const many = {
    ...spec,
    events: [],
    properties: Array.from({ length: 12 }, (_, i) => ({
      ...spec.properties[0],
      piid: i + 1,
      key: `2.${i + 1}`,
    })),
  };
  const result = await readDeviceHistory(client, device, many, 30, now);
  assert.ok(calls <= 8);
  assert.ok(result.records.length <= 1000);
  assert.equal(result.partial, true);
  client.getPropertyHistory = async () => {
    throw new Error('private-credentials');
  };
  const unavailable = await readDeviceHistory(client, device, { ...spec, events: [] }, 1, now);
  assert.equal(unavailable.status, 'unavailable');
  assert.deepEqual(unavailable.records, []);
  assert.ok(!JSON.stringify(unavailable).includes('private'));
});

test('partial property pages are labelled and inherited event names never become public history sources', async () => {
  const { client, events } = clientFixture();
  client.getPropertyHistory = async (_query, onPartial) => {
    onPartial?.();
    return [{ at: now, value: 7 }];
  };
  const result = await readDeviceHistory(
    client,
    device,
    { ...spec, events: [{ ...spec.events![0], name: 'constructor' }] },
    1,
    now,
  );
  assert.equal(result.partial, true);
  assert.equal(result.records.length, 1);
  assert.equal(events.length, 0);
});

test('multi-channel history starts at most two simultaneous cloud reads', async () => {
  const { client } = clientFixture();
  let active = 0,
    maximum = 0,
    calls = 0;
  client.getPropertyHistory = async () => {
    calls++;
    maximum = Math.max(maximum, ++active);
    await new Promise((resolve) => setImmediate(resolve));
    active--;
    return [];
  };
  const many = {
    ...spec,
    events: [],
    properties: Array.from({ length: 12 }, (_, i) => ({
      ...spec.properties[0],
      piid: i + 1,
      key: `2.${i + 1}`,
    })),
  };
  const result = await readDeviceHistory(client, device, many, 30, now);
  assert.equal(maximum, 2);
  assert.equal(calls, 8);
  assert.equal(result.partial, true);
});
