import assert from 'node:assert/strict';
import test from 'node:test';
import { MijiaClient, type AuthSession } from '../electron/protocol';
import { normalizeEventHistory } from '../electron/protocol/history';
import { rc4, signedNonce } from '../electron/protocol/crypto';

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
const query = { did: 'fixture-device', siid: 2, eiid: 1013, start: now - 86400_000, end: now };
function fixture(handler: (payload: Record<string, unknown>) => unknown | Promise<unknown>) {
  const calls: Record<string, unknown>[] = [];
  const client = new MijiaClient({
    now: () => now,
    fetch: (async (url, init) => {
      assert.equal(String(url), 'https://api.mijia.tech/app/user/get_user_device_data');
      const form = new URLSearchParams(String(init?.body));
      const key = Buffer.from(signedNonce(auth.ssecurity, form.get('_nonce')!), 'base64');
      const payload = JSON.parse(rc4(key, Buffer.from(form.get('data')!, 'base64')).toString());
      calls.push(payload);
      return new Response(JSON.stringify({ code: 0, result: await handler(payload) }));
    }) as typeof fetch,
  });
  client.setSession(auth);
  return { client, calls };
}

test('event history sends only a declared siid.eiid event key and excludes raw event arguments', async () => {
  const { client, calls } = fixture(() => [
    {
      time: now / 1000 - 10,
      key: '2.1013',
      type: 'event',
      value: '[{"piid":1,"value":"private-content"}]',
    },
  ]);
  assert.deepEqual(await client.getEventHistory(query), {
    records: [{ at: now - 10000 }],
    truncated: false,
  });
  assert.deepEqual(calls[0], {
    did: 'fixture-device',
    key: '2.1013',
    type: 'event',
    time_start: query.start / 1000,
    time_end: now / 1000,
    limit: 500,
  });
});

test('event rows are bounded, scoped, deduplicated, and sorted without leaking payloads', () => {
  const result = normalizeEventHistory(
    [
      { time: now / 1000 - 2, value: 'secret' },
      { time: now / 1000 - 2, value: 'different' },
      { time: now / 1000 - 1, did: query.did, key: '2.1013', type: 'event' },
      { time: now / 1000, did: 'other' },
      { time: now / 1000, key: '2.1' },
      { time: now / 1000, type: 'prop' },
      { time: now / 1000, code: -1 },
      { time: now / 1000 + 1 },
      { time: null },
      { time: 'invalid' },
    ],
    query,
  );
  assert.deepEqual(result, [{ at: now - 2000 }, { at: now - 1000 }]);
  assert.throws(() => normalizeEventHistory(Array(1001).fill({ time: now / 1000 }), query));
});

test('event pagination has a strict request cap and reports truncation', async () => {
  const { client, calls } = fixture((payload) =>
    Array.from({ length: 500 }, (_, i) => ({
      time: Number(payload.time_end) - i,
    })),
  );
  const result = await client.getEventHistory(query);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].time_end, now / 1000 - 500);
  assert.equal(result.records.length, 1000);
  assert.equal(result.truncated, true);
});

test('invalid event queries and expired sessions fail before network access', async () => {
  const { client, calls } = fixture(() => []);
  for (const invalid of [
    { ...query, eiid: 0 },
    { ...query, start: now },
    { ...query, end: now + 1 },
    { ...query, start: now - 91 * 86400_000 },
    { ...query, budgetMs: Infinity },
  ])
    await assert.rejects(client.getEventHistory(invalid));
  client.setSession({ ...auth, expireTime: now - 1, passToken: 'no-hidden-renewal' });
  await assert.rejects(client.getEventHistory(query), /登录/);
  assert.equal(calls.length, 0);
});

test('an account switch discards an in-flight event result', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { client } = fixture(async () => {
    await gate;
    return [{ time: now / 1000 }];
  });
  const pending = client.getEventHistory(query);
  client.setSession({ ...auth, userId: 'another-account' });
  release();
  await assert.rejects(pending, /账号已变化|取消/);
});

test('a later event-page network failure retains actual first-page records and marks partial', async () => {
  let page = 0;
  const { client } = fixture(() => {
    if (page++) throw new Error('private-upstream-message');
    return Array.from({ length: 500 }, (_, i) => ({ time: now / 1000 - i }));
  });
  const result = await client.getEventHistory(query);
  assert.equal(result.records.length, 500);
  assert.equal(result.truncated, true);
});
