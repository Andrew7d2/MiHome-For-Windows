import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MijiaClient,
  normalizePropertyHistory,
  ProtocolError,
  type AuthSession,
  type PropertyHistoryQuery,
} from '../electron/protocol';
import { rc4, signedNonce } from '../electron/protocol/crypto';
import { environmentHistory, clearEnvironmentHistoryCache } from '../electron/cloud-history';
import type { Device, PropertyView } from '../shared/types';

const now = 1800000000000;
const auth: AuthSession = {
  userId: '123',
  cUserId: 'fixture-cuid',
  ssecurity: 'AAECAwQFBgcICQoLDA0ODw==',
  serviceToken: 'fixture-token',
  deviceId: 'fixture-device',
  pass_o: 'fixture-pass',
  ua: 'fixture-agent',
  expireTime: now + 86400_000,
  saveTime: now,
};
const query: PropertyHistoryQuery = {
  did: 'fixture-device',
  siid: 2,
  piid: 1,
  start: now - 86400_000,
  end: now,
};
function historyClient(handler: (payload: Record<string, unknown>) => unknown) {
  const calls: Record<string, unknown>[] = [];
  const fetcher = (async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
    assert.equal(String(url), 'https://api.mijia.tech/app/user/get_user_device_data');
    const form = new URLSearchParams(String(init?.body));
    const key = Buffer.from(signedNonce(auth.ssecurity, form.get('_nonce')!), 'base64');
    const payload = JSON.parse(rc4(key, Buffer.from(form.get('data')!, 'base64')).toString());
    calls.push(payload);
    return new Response(JSON.stringify({ code: 0, result: handler(payload) }));
  }) as typeof fetch;
  const client = new MijiaClient({ fetch: fetcher, now: () => now });
  client.setSession(auth);
  return { client, calls };
}
function property(name: string, unit: string, siid = 2, piid = 1): PropertyView {
  return {
    key: `${siid}.${piid}`,
    siid,
    piid,
    name,
    description: name,
    format: 'float',
    access: ['read'],
    unit,
    status: 'unavailable',
  };
}
function device(
  did: string,
  model: string,
  kind: Device['kind'],
  properties: PropertyView[],
): Device {
  return {
    did,
    name: did,
    model,
    kind,
    online: false,
    homeId: '1',
    roomName: '房间',
    properties,
    actions: [],
  };
}
function helperClient(
  handler: (query: PropertyHistoryQuery) => Promise<{ at: number; value: number }[]>,
) {
  let account = 'account-a';
  let calls = 0;
  const client = {
    accountKey: () => account,
    getPropertyHistory: async (query: PropertyHistoryQuery) => {
      calls++;
      return handler(query);
    },
  } as unknown as MijiaClient;
  return {
    client,
    setAccount: (value: string) => {
      account = value;
    },
    calls: () => calls,
  };
}

test('property history sends the official MIOT siid.piid key and seconds while returning milliseconds', async () => {
  const { client, calls } = historyClient(() => [
    { time: now / 1000 - 100, value: '[22.5]', key: '2.1', type: 'prop', did: 'fixture-device' },
  ]);
  assert.deepEqual(await client.getPropertyHistory(query), [{ at: now - 100000, value: 22.5 }]);
  assert.deepEqual(calls[0], {
    did: 'fixture-device',
    key: '2.1',
    type: 'prop',
    time_start: query.start / 1000,
    time_end: now / 1000,
    limit: 500,
  });
});
test('history parser accepts scalar JSON but excludes malformed, future, conflicting and mismatched records', () => {
  const base = now / 1000;
  const result = normalizePropertyHistory(
    [
      { time: base - 10, value: '[0]' },
      { time: base - 9, value: '[false]' },
      { time: base - 8, value: '["ready"]' },
      { time: base - 7, value: '[22]' },
      { time: base - 7, value: '[23]' },
      { time: base - 6, value: '[1,2]' },
      { time: base - 5, value: '{"value":1}' },
      { time: base - 4, value: '[20]', did: 'different-device' },
      { time: base - 3, value: '[20]', key: '3.2' },
      { time: base + 1, value: '[99]' },
      { time: base - 2, value: '[99]', code: -1 },
      { time: null, value: '[99]' },
      { time: base - 1, value: '[99]', type: 'event' },
    ],
    query,
  );
  assert.deepEqual(result, [
    { at: now - 10000, value: 0 },
    { at: now - 9000, value: false },
    { at: now - 8000, value: 'ready' },
  ]);
  assert.throws(
    () =>
      normalizePropertyHistory(
        Array.from({ length: 1001 }, () => ({ time: base, value: 1 })),
        query,
      ),
    ProtocolError,
  );
});
test('invalid and older-than-90-day query bounds fail before any network request', async () => {
  const { client, calls } = historyClient(() => []);
  for (const invalid of [
    { ...query, start: query.end },
    { ...query, end: now + 1000 },
    { ...query, start: now - 91 * 86400_000 },
    { ...query, siid: 0 },
    { ...query, end: NaN },
  ])
    await assert.rejects(client.getPropertyHistory(invalid), ProtocolError);
  assert.equal(calls.length, 0);
});
test('a short history budget aborts network work and expired sessions do not start a hidden login refresh', async () => {
  let calls = 0;
  const fetcher = (async (_url: Parameters<typeof fetch>[0], init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      calls++;
      init!.signal!.addEventListener(
        'abort',
        () => reject(new Error('private-token-bearing-network-error')),
        { once: true },
      );
    })) as typeof fetch;
  const client = new MijiaClient({ fetch: fetcher, now: () => now });
  client.setSession(auth);
  const started = performance.now();
  await assert.rejects(
    client.getPropertyHistory({ ...query, budgetMs: 10 }),
    (error: ProtocolError) => error.kind === 'timeout' && !error.message.includes('private'),
  );
  assert.ok(performance.now() - started < 1000);
  assert.equal(calls, 1);
  client.setSession({ ...auth, expireTime: now - 1, passToken: 'fixture-pass-token' });
  await assert.rejects(
    client.getPropertyHistory(query),
    (error: ProtocolError) => error.kind === 'auth',
  );
  assert.equal(calls, 1);
});
test('history traverses descending pages backward and de-duplicates timestamps', async () => {
  const { client, calls } = historyClient((payload) =>
    calls.length === 1
      ? Array.from({ length: 500 }, (_, i) => ({ time: now / 1000 - i, value: '[22]' }))
      : [
          { time: Number(payload.time_end), value: '[23]' },
          { time: Number(payload.time_end) - 1, value: '[24]' },
        ],
  );
  const points = await client.getPropertyHistory(query);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].time_end, now / 1000 - 500);
  assert.equal(points.length, 502);
  assert.equal(points[0].at, now - 501000);
  assert.equal(points.at(-1)?.at, now);
});
test('history traverses ascending gateway pages forward', async () => {
  const { client, calls } = historyClient((payload) =>
    calls.length === 1
      ? Array.from({ length: 500 }, (_, i) => ({ time: query.start / 1000 + i, value: '[22]' }))
      : [{ time: Number(payload.time_start), value: '[23]' }],
  );
  const points = await client.getPropertyHistory(query);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].time_start, query.start / 1000 + 500);
  assert.equal(points.length, 501);
});
test('history enforces its four-page/2000-observation bound', async () => {
  const { client, calls } = historyClient((payload) =>
    Array.from({ length: 500 }, (_, i) => ({ time: Number(payload.time_end) - i, value: '[22]' })),
  );
  assert.equal((await client.getPropertyHistory(query)).length, 2000);
  assert.equal(calls.length, 4);
});
test('a repeated non-progressing gateway page stops instead of looping', async () => {
  const { client, calls } = historyClient(() =>
    Array.from({ length: 500 }, (_, i) => ({ time: now / 1000 - i, value: '[22]' })),
  );
  assert.equal((await client.getPropertyHistory(query)).length, 500);
  assert.equal(calls.length, 2);
});
test('environment history uses canonical units and permits offline devices historical observations', async () => {
  const sensor = device('sensor', 'fixture.sensor.test', 'sensor', [
    property('temperature', 'fahrenheit'),
    property('relative-humidity', 'ratio', 2, 2),
  ]);
  const purifier = device('purifier', 'zhimi.airpurifier.fixture', 'purifier', [
    property('pm2.5-density', 'microgram-per-cubic-meter'),
  ]);
  const monitor = device('monitor', 'qingping.airmonitor.fixture', 'sensor', [
    property('carbon-dioxide-density', 'ppm'),
    property('tvoc-density', 'microgram-per-cubic-meter', 2, 2),
    property('formaldehyde-density', 'milligram-per-cubic-meter', 2, 3),
  ]);
  const { client } = helperClient(async (q) => [
    {
      at: now - 3600000,
      value:
        q.did === 'sensor'
          ? q.piid === 1
            ? 68
            : 0.5
          : q.did === 'purifier'
            ? 12
            : q.piid === 1
              ? 500
              : q.piid === 2
                ? 100
                : 0.01,
    },
  ]);
  const points = await environmentHistory(client, [sensor, purifier, monitor], 7, now);
  assert.deepEqual(
    points.map((p) => [p.did, p.key, p.value, p.source]).sort(),
    [
      ['sensor', 'temperature', 20, 'cloud'],
      ['sensor', 'humidity', 50, 'cloud'],
      ['purifier', 'pm2.5', 12, 'cloud'],
      ['monitor', 'co2', 500, 'cloud'],
      ['monitor', 'tvoc', 0.1, 'cloud'],
      ['monitor', 'formaldehyde', 0.01, 'cloud'],
    ].sort(),
  );
  assert.ok(points.every((p) => p.at === now - 3600000));
});
test('unsupported categories/units, power properties and nonnumeric formats do not trigger history calls', async () => {
  const invalid = [
    device('light', 'fixture.light.test', 'light', [property('temperature', 'celsius')]),
    device('sensor', 'fixture.sensor.test', 'sensor', [
      property('temperature', 'unknown'),
      { ...property('relative-humidity', 'percentage'), format: 'bool' },
      property('electric-power', 'watt'),
    ]),
    device('purifier', 'zhimi.airpurifier.test', 'purifier', [property('temperature', 'celsius')]),
  ];
  const fake = helperClient(async () => [{ at: now, value: 99 }]);
  assert.deepEqual(await environmentHistory(fake.client, invalid, 1, now), []);
  assert.equal(fake.calls(), 0);
});
test('environment history caches for five minutes and isolates account/home metadata', async () => {
  const d = device('sensor', 'fixture.sensor.test', 'sensor', [property('temperature', 'celsius')]);
  const fake = helperClient(async () => [{ at: now - 1000, value: 22 }]);
  const first = await environmentHistory(fake.client, [d], 1, now);
  first[0].value = 99;
  assert.equal((await environmentHistory(fake.client, [d], 1, now + 1000))[0].value, 22);
  assert.equal(fake.calls(), 1);
  await environmentHistory(fake.client, [d], 1, now + 300001);
  assert.equal(fake.calls(), 2);
  fake.setAccount('account-b');
  await environmentHistory(fake.client, [d], 1, now + 300002);
  assert.equal(fake.calls(), 3);
  await environmentHistory(fake.client, [{ ...d, homeId: '2' }], 1, now + 300003);
  assert.equal(fake.calls(), 4);
  clearEnvironmentHistoryCache(fake.client);
  await environmentHistory(fake.client, [d], 1, now + 300004);
  assert.equal(fake.calls(), 5);
});
test('concurrent identical environment history requests share one fetch', async () => {
  const d = device('sensor', 'fixture.sensor.test', 'sensor', [property('temperature', 'celsius')]);
  let release!: (value: { at: number; value: number }[]) => void;
  const response = new Promise<{ at: number; value: number }[]>((resolve) => {
    release = resolve;
  });
  const fake = helperClient(async () => response);
  const first = environmentHistory(fake.client, [d], 1, now),
    second = environmentHistory(fake.client, [d], 1, now);
  release([{ at: now - 1000, value: 22 }]);
  const [a, b] = await Promise.all([first, second]);
  assert.equal(fake.calls(), 1);
  assert.deepEqual(a, b);
  assert.notEqual(a, b);
});
test('account changes discard an in-flight history result', async () => {
  const d = device('sensor', 'fixture.sensor.test', 'sensor', [property('temperature', 'celsius')]);
  let release!: (value: { at: number; value: number }[]) => void;
  const response = new Promise<{ at: number; value: number }[]>((resolve) => {
    release = resolve;
  });
  const fake = helperClient(async () => response);
  const pending = environmentHistory(fake.client, [d], 1, now);
  const rejected = assert.rejects(pending, (error: ProtocolError) => error.kind === 'cancelled');
  fake.setAccount('account-b');
  release([{ at: now, value: 22 }]);
  await rejected;
});
test('missing one property history preserves other real observations, including real zero', async () => {
  const d = device('sensor', 'fixture.sensor.test', 'sensor', [
    property('temperature', 'celsius'),
    property('relative-humidity', 'percentage', 2, 2),
  ]);
  const fake = helperClient(async (query) => {
    if (query.piid === 1) throw new ProtocolError('not available', 'network');
    return [{ at: now - 1000, value: 0 }];
  });
  assert.deepEqual(await environmentHistory(fake.client, [d], 1, now), [
    { did: 'sensor', key: 'humidity', value: 0, at: now - 1000, source: 'cloud' },
  ]);
});
test('environment history passes a per-property time budget and starts at most three concurrent queries', async () => {
  const properties = Array.from({ length: 6 }, (_, i) =>
    property('temperature', 'celsius', 2, i + 1),
  );
  const d = device('sensor', 'fixture.sensor.test', 'sensor', properties);
  let active = 0,
    maximum = 0;
  const fake = helperClient(async (query) => {
    assert.ok(query.budgetMs! > 0 && query.budgetMs! <= 10000);
    active++;
    maximum = Math.max(maximum, active);
    await new Promise<void>((resolve) => setImmediate(resolve));
    active--;
    return [{ at: now - 1000, value: 22 }];
  });
  await environmentHistory(fake.client, [d], 1, now);
  assert.equal(maximum, 3);
  assert.equal(fake.calls(), 6);
});
