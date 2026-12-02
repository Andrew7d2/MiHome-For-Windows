import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import {
  rc4,
  generateNonce,
  signedNonce,
  encryptionSignature,
  encryptParameters,
  decryptResponse,
} from '../electron/protocol/crypto';
import { LoginCookies, trustedLoginUrl, boundedFetch } from '../electron/protocol/transport';
import {
  MijiaClient,
  normalizeHomes,
  normalizeDevices,
  normalizePropertyResults,
  confirmCommand,
  normalizeSpec,
  validatePropertyValue,
  normalizeEnergyRecords,
  energySource,
  ProtocolError,
  type AuthSession,
  type SpecProperty,
} from '../electron/protocol';

const security = 'AAECAwQFBgcICQoLDA0ODw==';
const nonce = 'AAECAwQFBgcBxY8A';
const signed = 'TnwRj1PnSsWF3/ETTzPD3M3Gl3PkO67wp5tEz/uFQpg=';
const auth: AuthSession = {
  userId: '123',
  cUserId: 'fixture-cuid',
  ssecurity: security,
  serviceToken: 'fixture-service-token',
  passToken: 'fixture-pass-token',
  deviceId: 'fixture-device',
  pass_o: 'fixture-pass-o',
  ua: 'fixture-user-agent',
  expireTime: 9999999999999,
  saveTime: 0,
};
const prop: SpecProperty = {
  key: '2.1',
  siid: 2,
  piid: 1,
  name: 'brightness',
  description: '亮度',
  service: 'light',
  serviceDescription: '灯',
  format: 'uint8',
  access: ['read', 'write'],
  range: [0, 100, 5],
};
const query = { did: '1234', siid: 2, piid: 1 };
function json(value: unknown, headers?: HeadersInit) {
  return new Response('&&&START&&&' + JSON.stringify(value), { headers });
}
function cloud(value: unknown) {
  return new Response(JSON.stringify({ code: 0, result: value }));
}
function fakeFetch(
  handler: (url: string, init: RequestInit) => Response | Promise<Response>,
): typeof fetch {
  return (async (url: Parameters<typeof fetch>[0], init?: RequestInit) =>
    handler(String(url), init ?? {})) as typeof fetch;
}

test('RC4 matches RFC 6229 vectors at byte zero and the Xiaomi 1024-byte discard', () => {
  const key = Buffer.from('0102030405', 'hex');
  assert.equal(rc4(key, Buffer.alloc(16), 0).toString('hex'), 'b2396305f03dc027ccc3524a0a1118a8');
  assert.equal(
    rc4(key, Buffer.alloc(16), 1024).toString('hex'),
    '30abbcc7c20b01609f23ee2d5f6bb7df',
  );
});
test('nonce includes eight random bytes and a big-endian minute counter', () => {
  assert.equal(generateNonce(0x01c58f00 * 60000, Buffer.from('0001020304050607', 'hex')), nonce);
});
test('signed nonce and plaintext hash match independent SHA-256/SHA-1 vectors', () => {
  assert.equal(signedNonce(security, nonce), signed);
  assert.equal(
    encryptionSignature('/miotspec/prop/get', 'POST', signed, { data: '{}' }),
    'HnNn3VlmP/5gDlgV/OwOSweS/bw=',
  );
  const encrypted = encryptParameters('/miotspec/prop/get', {}, security, nonce);
  assert.deepEqual(Object.keys(encrypted), [
    'data',
    'rc4_hash__',
    'signature',
    'ssecurity',
    '_nonce',
  ]);
  assert.equal(
    rc4(Buffer.from(signed, 'base64'), Buffer.from(encrypted.data, 'base64')).toString(),
    '{}',
  );
  assert.equal(
    rc4(Buffer.from(signed, 'base64'), Buffer.from(encrypted.rc4_hash__, 'base64')).toString(),
    'HnNn3VlmP/5gDlgV/OwOSweS/bw=',
  );
  assert.equal(
    encrypted.signature,
    encryptionSignature('/miotspec/prop/get', 'POST', signed, {
      data: encrypted.data,
      rc4_hash__: encrypted.rc4_hash__,
    }),
  );
});
test('encrypted and encrypted gzip responses decode; malformed base64 is rejected', () => {
  const input = JSON.stringify({ code: 0, result: { value: '米家' } });
  assert.equal(
    decryptResponse(
      security,
      nonce,
      rc4(Buffer.from(signed, 'base64'), Buffer.from(input)).toString('base64'),
    ),
    input,
  );
  assert.equal(
    decryptResponse(
      security,
      nonce,
      rc4(Buffer.from(signed, 'base64'), gzipSync(input)).toString('base64'),
    ),
    input,
  );
  assert.throws(() => decryptResponse(security, nonce, 'not/base64!'), ProtocolError);
});
test('passport redirect validation rejects external and credential-bearing URLs', () => {
  for (const url of [
    'https://evil.example/',
    'http://account.xiaomi.com/',
    'https://account.xiaomi.com.evil.example/',
    'https://user:password@account.xiaomi.com/',
    'https://account.xiaomi.com:444/',
    'https://account.xiaomi.com\\@evil.example/',
  ]) {
    assert.throws(() => trustedLoginUrl(url), ProtocolError);
  }
  assert.equal(trustedLoginUrl('/pass/serviceLogin').hostname, 'account.xiaomi.com');
  assert.throws(() => trustedLoginUrl('https://api.mijia.tech/sts', true), ProtocolError);
});
test('login cookies respect domain and path boundaries', () => {
  const jar = new LoginCookies();
  jar.set('deviceId', 'fixture');
  jar.absorb(
    new Response('ok', {
      headers: { 'set-cookie': 'session=private; Domain=account.xiaomi.com; Path=/pass' },
    }),
    new URL('https://account.xiaomi.com/pass/login'),
  );
  jar.absorb(
    new Response('ok', { headers: { 'set-cookie': 'evil=secret; Domain=evil.example; Path=/' } }),
    new URL('https://account.xiaomi.com/pass/login'),
  );
  assert.match(jar.header(new URL('https://account.xiaomi.com/pass/login')), /session=private/);
  assert.doesNotMatch(jar.header(new URL('https://account.xiaomi.com/password')), /session/);
  assert.equal(jar.header(new URL('https://api.mijia.tech/sts')), '');
  assert.equal(jar.find('evil'), undefined);
});
test('QR login uses mijia SID, follows validated callbacks, and returns no polling/token secrets', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const responses = [
    json({
      code: 70016,
      location: 'https://account.xiaomi.com/pass/login?sid=mijia&_sign=fixture',
    }),
    json({
      code: 0,
      loginUrl: 'https://c3.account.xiaomi.com/longPolling/login?ticket=fixture',
      lp: 'https://c3.lp.account.xiaomi.com/lp/s?ticket=private',
    }),
    json({
      code: 0,
      userId: '123',
      cUserId: 'fixture-cuid',
      ssecurity: security,
      passToken: 'fixture-pass-token',
      location: 'https://sts.api.mijia.tech/mijia/sts?ticket=private',
    }),
    new Response('', {
      status: 302,
      headers: {
        location: 'https://api.mijia.tech/finish',
        'set-cookie': 'serviceToken=fixture-service-token; Domain=api.mijia.tech; Path=/',
      },
    }),
    new Response('ok'),
    cloud({}),
  ];
  const client = new MijiaClient({
    now: () => 1000,
    fetch: fakeFetch((url, init) => {
      calls.push({ url, init });
      return responses.shift()!;
    }),
  });
  const start = await client.beginQrLogin();
  assert.equal(start.status, 'waiting');
  assert.deepEqual(Object.keys(start), ['status', 'loginUrl', 'expiresAt']);
  assert.equal(new URL(calls[0].url).searchParams.get('sid'), 'mijia');
  assert.deepEqual(await client.pollQrLogin(), { status: 'authenticated' });
  assert.equal(client.getSession()?.serviceToken, auth.serviceToken);
  assert.equal(client.getSession()?.expireTime, 1000 + 30 * 86400_000);
  assert.equal(new URL(calls[3].url).hostname, 'sts.api.mijia.tech');
  assert.equal(new Headers(calls[3].init.headers).get('cookie'), '');
  assert.match(
    new Headers(calls[4].init.headers).get('cookie')!,
    /serviceToken=fixture-service-token/,
  );
  assert.equal(await client.checkSession(), true);
  assert.equal(new URL(calls[5].url).pathname, '/app/v2/message/v2/check_new_msg');
  assert.match(
    new Headers(calls[5].init.headers).get('cookie')!,
    /serviceToken=fixture-service-token/,
  );
});

test('a long-poll timeout keeps the QR pending without starting credential exchange', async () => {
  const responses = [
    json({ code: 70016, location: '/pass/login?sid=mijia' }),
    json({ code: 0, loginUrl: '/qr?ticket=fixture', lp: '/longPolling/check?ticket=fixture' }),
  ];
  let polls = 0;
  const client = new MijiaClient({
    fetch: fakeFetch((url) => {
      if (new URL(url).pathname === '/longPolling/check') {
        polls++;
        if (polls === 1) throw new ProtocolError('fixture polling timeout', 'timeout');
        return json({ code: 700 });
      }
      return responses.shift()!;
    }),
  });
  await client.beginQrLogin();
  assert.deepEqual(await client.pollQrLogin(), { status: 'waiting' });
  assert.deepEqual(await client.pollQrLogin(), { status: 'waiting' });
  assert.equal(polls, 2);
  assert.equal(client.getSession(), undefined);
});

test('a credential callback timeout is reported after phone confirmation, never waiting for scan', async () => {
  const responses = [
    json({ code: 70016, location: '/pass/login?sid=mijia' }),
    json({ code: 0, loginUrl: '/qr?ticket=fixture', lp: '/longPolling/check?ticket=fixture' }),
    json({
      code: 0,
      userId: '123',
      cUserId: auth.cUserId,
      ssecurity: security,
      location: 'https://sts.api.mijia.tech/mijia/sts?ticket=fixture',
    }),
  ];
  let requests = 0;
  const client = new MijiaClient({
    fetch: fakeFetch(() => {
      requests++;
      if (requests === 4) throw new ProtocolError('fixture callback timeout', 'timeout');
      return responses.shift()!;
    }),
  });
  await client.beginQrLogin();
  await assert.rejects(client.pollQrLogin(), (error: ProtocolError) => error.kind === 'timeout');
  assert.deepEqual(await client.pollQrLogin(), { status: 'expired' });
  assert.equal(requests, 4, 'The consumed polling ticket must not be requested again');
  assert.equal(client.getSession(), undefined);
});
test('pending QR polls and local expiry do not fabricate authentication', async () => {
  let now = 1000;
  const responses = [
    json({ code: 70016, location: '/pass/login?sid=mijia' }),
    json({ code: 0, loginUrl: '/qr?ticket=fixture', lp: '/longPolling/check?ticket=fixture' }),
    json({ code: 700 }),
  ];
  const client = new MijiaClient({ now: () => now, fetch: fakeFetch(() => responses.shift()!) });
  await client.beginQrLogin();
  assert.deepEqual(await client.pollQrLogin(), { status: 'waiting' });
  assert.equal(client.getSession(), undefined);
  now = 181001;
  assert.deepEqual(await client.pollQrLogin(), { status: 'expired' });
});
test('logout cancels stale QR completion without replacing session', async () => {
  let release!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    release = resolve;
  });
  const client = new MijiaClient({ fetch: fakeFetch(() => pending) });
  const login = client.beginQrLogin();
  client.setSession(undefined);
  release(json({ code: 70016, location: '/pass/login?sid=mijia' }));
  await assert.rejects(login, (error: ProtocolError) => error.kind === 'cancelled');
  assert.equal(client.getSession(), undefined);
});
test('QR callback cannot redirect to an untrusted host', async () => {
  const responses = [
    json({ code: 70016, location: '/pass/login?sid=mijia' }),
    json({ code: 0, loginUrl: '/qr?ticket=fixture', lp: '/longPolling/check?ticket=fixture' }),
    json({
      code: 0,
      userId: '123',
      cUserId: 'fixture-cuid',
      ssecurity: security,
      location: 'https://api.mijia.tech/sts',
    }),
    new Response('', { status: 302, headers: { location: 'https://evil.example/collect' } }),
  ];
  let count = 0;
  const client = new MijiaClient({
    fetch: fakeFetch(() => {
      count++;
      return responses.shift()!;
    }),
  });
  await client.beginQrLogin();
  await assert.rejects(client.pollQrLogin(), ProtocolError);
  assert.equal(count, 4);
  assert.equal(client.getSession(), undefined);
});
test('cloud transport sends encrypted parameters, and decodes encrypted gzip responses', async () => {
  const client = new MijiaClient({
    timezone: 'Asia/Makassar',
    fetch: fakeFetch((url, init) => {
      assert.equal(url, 'https://api.mijia.tech/app/miotspec/prop/get');
      assert.equal(init.redirect, 'manual');
      const headers = new Headers(init.headers);
      assert.equal(headers.get('miot-encrypt-algorithm'), 'ENCRYPT-RC4');
      assert.match(headers.get('cookie')!, /timezone_id=Asia\/Makassar/);
      const form = new URLSearchParams(String(init.body));
      const currentSigned = signedNonce(security, form.get('_nonce')!);
      const data = JSON.parse(
        rc4(
          Buffer.from(currentSigned, 'base64'),
          Buffer.from(form.get('data')!, 'base64'),
        ).toString(),
      );
      assert.deepEqual(data, { params: [query], datasource: 1 });
      const response = gzipSync(
        JSON.stringify({ code: 0, result: [{ ...query, code: 0, value: 25, updateTime: 10 }] }),
      );
      return new Response(rc4(Buffer.from(currentSigned, 'base64'), response).toString('base64'));
    }),
  });
  client.setSession(auth);
  assert.deepEqual(await client.readProperties([query]), [
    { ...query, code: 0, value: 25, updatedAt: 10000 },
  ]);
});
test('cloud authentication and network errors never expose raw response or token URL', async () => {
  const client = new MijiaClient({
    fetch: fakeFetch(
      () => new Response(JSON.stringify({ code: -6, desc: 'secret-account secret-token' })),
    ),
  });
  client.setSession(auth);
  await assert.rejects(
    client.checkSession(),
    (error: ProtocolError) => error.kind === 'auth' && !error.message.includes('secret'),
  );
  await assert.rejects(
    boundedFetch(
      fakeFetch(() => {
        throw new Error('https://account.xiaomi.com/?token=secret');
      }),
      'https://account.xiaomi.com',
    ),
    (error: ProtocolError) => error.kind === 'network' && !error.message.includes('secret'),
  );
});
test('HTTP body limit aborts oversized reads', async () => {
  await assert.rejects(
    boundedFetch(
      fakeFetch(() => new Response('abcdefghij')),
      'https://miot-spec.org',
      {},
      1000,
      4,
    ),
    ProtocolError,
  );
});
test('cloud list mapping preserves home IDs, room membership, spec type and shared flag', () => {
  const homes = normalizeHomes([
    {
      id: 42,
      uid: 123,
      name: '家',
      dids: ['11'],
      roomlist: [{ id: 2, name: '客厅', dids: ['11'] }],
    },
  ]);
  const devices = normalizeDevices(
    [
      {
        did: '11',
        name: '灯',
        model: 'yeelink.light.lamp4',
        spec_type: 'urn:miot-spec-v2:device:light:0000A001:yeelink-lamp4:1',
        isOnline: true,
      },
    ],
    homes[0],
  );
  assert.equal(homes[0].uid, '123');
  assert.equal(devices[0].homeId, '42');
  assert.equal(devices[0].roomName, '客厅');
  assert.equal(devices[0].online, true);
  assert.equal(
    normalizeDevices([{ did: '12', isOnline: false }], undefined, true)[0].homeId,
    'shared',
  );
});
test('out-of-order property responses match identifiers; missing/failed values stay unknown', () => {
  const second = { ...query, piid: 2 };
  const third = { ...query, piid: 3 };
  const results = normalizePropertyResults(
    [
      { ...second, code: 0, value: true },
      { ...query, code: -4004, value: 0 },
      { ...third, code: 0 },
    ],
    [query, second, third],
  );
  assert.equal(results[0].code, -4004);
  assert.equal(results[0].value, undefined);
  assert.equal(results[1].value, true);
  assert.equal(results[2].code, -1);
  assert.throws(
    () =>
      normalizePropertyResults(
        [
          { ...query, code: 0, value: 1 },
          { ...query, code: 0, value: 2 },
        ],
        [query],
      ),
    ProtocolError,
  );
});
test('a gateway accepted command is distinct from a confirmed command; mismatched IDs fail', () => {
  assert.deepEqual(confirmCommand({ ...query, code: 1 }, query), { status: 'accepted', code: 1 });
  assert.deepEqual(confirmCommand({ ...query, code: 0 }, query), { status: 'confirmed', code: 0 });
  assert.throws(
    () => confirmCommand({ ...query, did: 'different', code: 0 }, query),
    ProtocolError,
  );
  assert.throws(() => confirmCommand({ code: 0 }, query), ProtocolError);
  assert.deepEqual(confirmCommand({ code: 0 }, { did: '1234', siid: 2, aiid: 1 }), {
    status: 'confirmed',
    code: 0,
  });
});
test('writes validate access, exact type, range, step, enum and uint width before networking', async () => {
  for (const value of ['25', -1, 101, 12, Infinity, NaN, true])
    assert.throws(() => validatePropertyValue(prop, value), ProtocolError);
  assert.equal(validatePropertyValue(prop, 25), 25);
  assert.throws(() => validatePropertyValue({ ...prop, access: ['read'] }, 25), ProtocolError);
  assert.throws(() => validatePropertyValue({ ...prop, range: undefined }, 256), ProtocolError);
  assert.throws(
    () => validatePropertyValue({ ...prop, values: [{ value: 0, description: 'off' }] }, 25),
    ProtocolError,
  );
  let calls = 0;
  const client = new MijiaClient({
    fetch: fakeFetch(() => {
      calls++;
      return cloud([{ ...query, code: 0 }]);
    }),
  });
  client.setSession(auth);
  await assert.rejects(client.writeProperty(query, 12, prop), ProtocolError);
  assert.equal(calls, 0);
  assert.deepEqual(await client.writeProperty(query, 25, prop), { status: 'confirmed', code: 0 });
  assert.equal(calls, 1);
});
test('spec parser preserves identical property names by IDs and action input definitions', () => {
  const raw = {
    type: 'urn:miot-spec-v2:device:light:fixture',
    description: 'light',
    services: [
      { iid: 1, type: 'urn:miot-spec-v2:service:device-information:fixture', properties: [] },
      {
        iid: 2,
        type: 'urn:miot-spec-v2:service:light:fixture',
        description: '灯',
        properties: [
          {
            iid: 1,
            type: 'urn:miot-spec-v2:property:on:fixture',
            description: 'on',
            format: 'bool',
            access: ['read', 'write'],
          },
        ],
        actions: [{ iid: 1, type: 'urn:miot-spec-v2:action:toggle:fixture', in: [], out: [] }],
      },
      {
        iid: 3,
        type: 'urn:miot-spec-v2:service:speaker:fixture',
        properties: [
          {
            iid: 1,
            type: 'urn:miot-spec-v2:property:on:fixture',
            format: 'bool',
            access: ['read'],
          },
          {
            iid: 2,
            type: 'urn:miot-spec-v2:property:text:fixture',
            format: 'string',
            access: ['write'],
          },
        ],
        actions: [
          {
            iid: 1,
            type: 'urn:miot-spec-v2:action:execute-text-directive:fixture',
            in: [2],
            out: [],
          },
        ],
      },
    ],
  };
  const spec = normalizeSpec(raw, 'fixture.model', 'urn:miot-spec-v2:device:light:fixture');
  assert.deepEqual(
    spec.properties.filter((p) => p.name === 'on').map((p) => p.key),
    ['2.1', '3.1'],
  );
  assert.deepEqual(spec.actions[1].in, [2]);
});
test('actions validate metadata input count and type, then send the MIOT in field', async () => {
  const inputProp = {
    ...prop,
    piid: 2,
    key: '2.2',
    name: 'text',
    format: 'string',
    range: undefined,
  };
  const action = {
    siid: 2,
    aiid: 1,
    name: 'execute-text-directive',
    description: '文字指令',
    service: 'speaker',
    serviceDescription: '音箱',
    in: [2],
    out: [],
  };
  const spec = {
    model: 'fixture.speaker',
    specType: 'fixture',
    description: 'speaker',
    properties: [inputProp],
    actions: [action],
  };
  let calls = 0;
  const client = new MijiaClient({
    fetch: fakeFetch((_url, init) => {
      calls++;
      const form = new URLSearchParams(String(init.body));
      const key = Buffer.from(signedNonce(security, form.get('_nonce')!), 'base64');
      const payload = JSON.parse(rc4(key, Buffer.from(form.get('data')!, 'base64')).toString());
      assert.deepEqual(payload.params.in, ['开灯']);
      return cloud({ code: 0 });
    }),
  });
  client.setSession(auth);
  await assert.rejects(
    client.runAction({ did: '1234', siid: 2, aiid: 1 }, [25], action, spec),
    ProtocolError,
  );
  assert.equal(calls, 0);
  assert.deepEqual(
    await client.runAction({ did: '1234', siid: 2, aiid: 1 }, ['开灯'], action, spec),
    { status: 'confirmed', code: 0 },
  );
});
test('energy normalization converts known units, excludes out-of-range and malformed values, and never fills missing days with zero', () => {
  const source = energySource('cuco.plug.v3', [])!;
  assert.equal(source.kwhFactor, 0.01);
  assert.equal(
    energySource('unknown', [{ ...prop, name: 'electric-power', unit: 'watt' }]),
    undefined,
  );
  const rows = normalizeEnergyRecords(
    [
      { time: 100, value: '[123]' },
      { time: 101, value: '[0]' },
      { time: 102, value: '__import__("os")' },
      { time: 99, value: '[9999]' },
      { time: 103, value: '[true]' },
      { time: 104, value: '[-1]' },
      { time: 105, value: '[50]', code: -1 },
    ],
    source,
    100000,
    106000,
  );
  assert.deepEqual(rows, [
    { at: 100000, kwh: 1.23 },
    { at: 101000, kwh: 0 },
  ]);
});

test('read diagnostics report actual cloud results and clear metadata across accounts', async () => {
  let code = -4004;
  const client = new MijiaClient({
    fetch: fakeFetch(() => cloud([{ ...query, code, value: 30 }])),
  });
  client.setSession(auth);
  await client.readProperties([query]);
  assert.equal(client.deviceDiagnostic(query.did)?.route, 'Cloud');
  assert.equal(client.deviceDiagnostic(query.did)?.error, 'device');
  assert.ok(client.deviceDiagnostic(query.did)?.respondedAt);
  code = 0;
  await client.readProperties([query]);
  assert.equal(client.deviceDiagnostic(query.did)?.error, undefined);
  client.setSession({ ...auth, userId: '456' });
  assert.equal(client.deviceDiagnostic(query.did), undefined);
});
