import assert from 'node:assert/strict';
import test from 'node:test';
import { MijiaClient, type AuthSession } from '../electron/protocol';
import { normalizeBleDoorHistory } from '../electron/protocol/history';
import { rc4, signedNonce } from '../electron/protocol/crypto';
import { readDeviceHistory } from '../electron/device-history';
import type { Device } from '../shared/types';
import type { DeviceSpec } from '../electron/protocol';

const now = 1792905000000;
const query = { did: 'blt.fixture-door', start: now - 7 * 86400_000, end: now };
const auth: AuthSession = {
  userId: 'fixture-user',
  cUserId: 'fixture-cuid',
  ssecurity: 'AAECAwQFBgcICQoLDA0ODw==',
  serviceToken: 'fixture-token',
  deviceId: 'fixture-device',
  pass_o: 'fixture-pass',
  ua: 'fixture-agent',
  expireTime: now + 86400_000,
  saveTime: now,
};
const samples = [
  { time: 1792904873, key: '4121', type: 'prop', value: '["01"]' },
  { time: 1792904814, key: '4121', type: 'prop', value: '["00"]' },
];
function clientFixture(handler: (payload: Record<string, unknown>) => unknown | Promise<unknown>) {
  const calls: Record<string, unknown>[] = [];
  const client = new MijiaClient({
    now: () => now,
    fetch: (async (url, init) => {
      assert.equal(String(url), 'https://api.mijia.tech/app/user/get_user_device_data');
      const form = new URLSearchParams(String(init?.body));
      const nonce = Buffer.from(signedNonce(auth.ssecurity, form.get('_nonce')!), 'base64');
      const payload = JSON.parse(rc4(nonce, Buffer.from(form.get('data')!, 'base64')).toString());
      calls.push(payload);
      return new Response(JSON.stringify({ code: 0, result: await handler(payload) }));
    }) as typeof fetch,
  });
  client.setSession(auth);
  return { client, calls };
}
const device: Device = {
  did: query.did,
  model: 'isa.magnet.dw2hl',
  name: '门窗传感器',
  kind: 'sensor',
  homeId: 'home',
  online: false,
  roomName: '',
  properties: [],
  actions: [],
};
const spec: DeviceSpec = {
  model: device.model,
  specType: 'urn:miot-spec-v2:device:magnet-sensor:0000A016:isa-dw2hl:1',
  description: '门窗传感器',
  actions: [],
  properties: [
    {
      key: '2.2',
      siid: 2,
      piid: 2,
      name: 'contact-state',
      description: '接触状态',
      service: 'magnet-sensor',
      serviceDescription: '门窗传感器',
      format: 'bool',
      access: ['read', 'notify'],
    },
  ],
};

test('BLE door history reads the actual cloud prop4121 rows instead of empty MIoT 2.2 history', async () => {
  const { client, calls } = clientFixture((payload) => (payload.key === '4121' ? samples : []));
  const result = await readDeviceHistory(client, device, spec, 7, now);
  assert.deepEqual(
    result.records.map((row) => [row.at, row.label]),
    [
      [1792904873000, '门窗已关闭'],
      [1792904814000, '门窗已打开'],
    ],
  );
  assert.ok(calls.some((payload) => payload.key === '4121' && payload.type === 'prop'));
  assert.ok(calls.every((payload) => payload.did === query.did));
});

test('BLE parsing rejects wrong identities, malformed or multibyte values and conflicting duplicate times', () => {
  assert.deepEqual(
    normalizeBleDoorHistory(
      [
        ...samples,
        samples[0],
        { time: 1792904800, key: '4121', value: '["02"]' },
        { time: 1792904790, key: '4121', value: '["00"]' },
        { time: 1792904790, key: '4121', value: '["01"]' },
        { time: 1792904780, key: '4121', value: '["0000"]' },
        { time: 1792904770, key: 'token', value: '["00"]' },
        { time: 1792904760, key: '4121', type: 'event', value: '["00"]' },
        { time: 1792904750, key: '4121', did: 'another-door', value: '["00"]' },
        { time: now / 1000 + 1, key: '4121', value: '["00"]' },
      ],
      query,
    ),
    [
      { at: 1792904800000, value: '02' },
      { at: 1792904814000, value: '00' },
      { at: 1792904873000, value: '01' },
    ],
  );
});

test('BLE door history bounds pagination and never reads after account changes', async () => {
  const { client, calls } = clientFixture((payload) =>
    Array.from({ length: 500 }, (_, i) => ({
      time: Number(payload.time_end) - i,
      key: '4121',
      type: 'prop',
      value: '["01"]',
    })),
  );
  let partial = false;
  const result = await client.getBleDoorHistory(query, () => {
    partial = true;
  });
  assert.equal(calls.length, 4);
  assert.equal(result.length, 2000);
  assert.equal(partial, true);
  assert.equal(calls[1].time_end, now / 1000 - 500);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pendingFixture = clientFixture(async () => {
    await gate;
    return samples;
  });
  const pending = pendingFixture.client.getBleDoorHistory(query);
  pendingFixture.client.setSession({ ...auth, userId: 'other-user' });
  release();
  await assert.rejects(pending, /变化|取消/);
});

test('BLE fallback is limited to the proven model, BLE device and public contact-state metadata', async () => {
  const candidates: [Device, DeviceSpec][] = [
    [
      { ...device, model: 'unknown.magnet.one' },
      { ...spec, model: 'unknown.magnet.one' },
    ],
    [{ ...device, did: 'wifi-device' }, spec],
    [device, { ...spec, properties: [] }],
  ];
  for (const [candidate, candidateSpec] of candidates) {
    const { client, calls } = clientFixture(() => []);
    await readDeviceHistory(client, candidate, candidateSpec, 1, now);
    assert.ok(!calls.some((payload) => payload.key === '4121'));
  }
});
