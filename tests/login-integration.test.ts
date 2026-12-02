import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { HomeService } from '../electron/service';
import { Store } from '../electron/store';
import { MijiaClient, type AuthSession } from '../electron/protocol';
import { rc4, signedNonce } from '../electron/protocol/crypto';
import type { Snapshot } from '../shared/types';

class MemoryStore extends Store {
  readonly values = new Map<string, unknown>();

  constructor() {
    super('fixture-memory-only');
  }

  override async read<T>(name: string, fallback: T): Promise<T> {
    return structuredClone((this.values.has(name) ? this.values.get(name) : fallback) as T);
  }

  override async save(name: string, value: unknown): Promise<void> {
    this.values.set(name, structuredClone(value));
  }
}

const fakeAuth = {
  userId: '1234567',
  cUserId: 'fixture-private-cuid',
  ssecurity: 'AAECAwQFBgcICQoLDA0ODw==',
  passToken: 'fixture-private-pass-token',
  psecurity: 'fixture-private-passport-security',
  nonce: 'fixture-private-nonce',
  serviceToken: 'fixture-private-service-token',
};
const specType =
  'urn:miot-spec-v2:device:temperature-humidity-sensor:0000A00A:miaomiaoce-fixture:1';

function passportResponse(value: unknown): Response {
  return new Response(`&&&START&&&${JSON.stringify(value)}`);
}

test('phone QR confirmation completes STS exchange and first household sync through the real TypeScript stack', async () => {
  const now = Date.now();
  const requests: { host: string; path: string; method: string }[] = [];
  const cloudCalls: { path: string; payload: Record<string, unknown> }[] = [];
  let callbackRequested = false;
  let callbackFinished = false;

  const fetcher: typeof fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    const headers = new Headers(init.headers);
    requests.push({ host: url.hostname, path: url.pathname, method });
    assert.equal(init.redirect, 'manual');
    if (url.hostname === 'account.xiaomi.com' && url.pathname === '/pass2/profile/home') {
      return passportResponse({
        code: 0,
        data: { userId: fakeAuth.userId, nickName: '协议测试昵称' },
      });
    }

    if (url.hostname === 'account.xiaomi.com' && url.pathname === '/pass/serviceLogin') {
      assert.equal(method, 'GET');
      assert.equal(url.searchParams.get('sid'), 'mijia');
      return passportResponse({
        code: 70016,
        callback: 'https://sts.api.mijia.tech/mijia/sts',
        location:
          'https://account.xiaomi.com/fe/service/login?sid=mijia&callback=https%3A%2F%2Fsts.api.mijia.tech%2Fmijia%2Fsts&_sign=fixture-sign',
      });
    }
    if (url.hostname === 'account.xiaomi.com' && url.pathname === '/longPolling/loginUrl') {
      assert.equal(url.searchParams.get('sid'), 'mijia');
      return passportResponse({
        code: 0,
        loginUrl: 'https://c3.account.xiaomi.com/longPolling/login?ticket=fixture-qr-ticket',
        lp: 'https://c3.lp.account.xiaomi.com/lp/s?ticket=fixture-private-poll-ticket',
      });
    }
    if (url.hostname === 'c3.lp.account.xiaomi.com' && url.pathname === '/lp/s') {
      return passportResponse({
        code: 0,
        ...fakeAuth,

        serviceToken: undefined,
        location: 'https://sts.api.mijia.tech/mijia/sts?ticket=fixture-private-callback-ticket',
      });
    }
    if (url.hostname === 'sts.api.mijia.tech' && url.pathname === '/mijia/sts') {
      callbackRequested = true;
      assert.equal(method, 'GET');
      assert.doesNotMatch(headers.get('cookie') ?? '', /serviceToken=/);
      return new Response('', {
        status: 302,
        headers: {
          location: 'https://api.mijia.tech/finish',
          'set-cookie': `serviceToken=${fakeAuth.serviceToken}; Domain=.mijia.tech; Path=/; Secure; HttpOnly`,
        },
      });
    }
    if (url.hostname === 'api.mijia.tech' && url.pathname === '/finish') {
      assert.equal(callbackRequested, true);
      assert.match(headers.get('cookie') ?? '', /serviceToken=fixture-private-service-token/);
      callbackFinished = true;
      return new Response('ok');
    }
    if (url.hostname === 'miot-spec.org' && url.pathname === '/miot-spec-v2/instance') {
      assert.equal(url.searchParams.get('type'), specType);
      assert.equal(headers.get('cookie'), null);
      return new Response(
        JSON.stringify({
          type: specType,
          description: '温湿度传感器',
          services: [
            {
              iid: 2,
              type: 'urn:miot-spec-v2:service:environment:0000780A:miaomiaoce-fixture:1',
              description: '环境',
              properties: [
                {
                  iid: 1,
                  type: 'urn:miot-spec-v2:property:temperature:00000020:miaomiaoce-fixture:1',
                  description: '温度',
                  format: 'float',
                  access: ['read', 'notify'],
                  unit: 'celsius',
                  'value-range': [-40, 100, 0.1],
                },
                {
                  iid: 2,
                  type: 'urn:miot-spec-v2:property:relative-humidity:0000001C:miaomiaoce-fixture:1',
                  description: '湿度',
                  format: 'float',
                  access: ['read', 'notify'],
                  unit: 'percentage',
                  'value-range': [0, 100, 0.1],
                },
              ],
            },
          ],
        }),
      );
    }

    assert.equal(url.hostname, 'api.mijia.tech', 'Unrecognized fixture endpoint');
    assert.equal(method, 'POST');
    assert.equal(callbackFinished, true, 'Cloud sync must follow STS credential exchange');
    const cookies = headers.get('cookie') ?? '';
    assert.match(cookies, /cUserId=fixture-private-cuid/);
    assert.match(cookies, /serviceToken=fixture-private-service-token/);
    assert.match(cookies, /yetAnotherServiceToken=fixture-private-service-token/);
    assert.equal(headers.get('miot-encrypt-algorithm'), 'ENCRYPT-RC4');
    const form = new URLSearchParams(String(init.body));
    assert.equal(form.get('ssecurity'), fakeAuth.ssecurity);
    const key = Buffer.from(signedNonce(fakeAuth.ssecurity, form.get('_nonce')!), 'base64');
    const payload = JSON.parse(
      rc4(key, Buffer.from(form.get('data')!, 'base64')).toString('utf8'),
    ) as Record<string, unknown>;
    cloudCalls.push({ path: url.pathname, payload });

    let result: unknown;
    switch (url.pathname) {
      case '/app/v2/homeroom/gethome_merged':
        result = {
          homelist: [
            {
              id: '42',
              uid: fakeAuth.userId,
              name: '真实协议测试家庭',
              dids: ['fixture-sensor'],
              roomlist: [{ id: '7', name: '客厅', dids: ['fixture-sensor'] }],
            },
          ],
        };
        break;
      case '/app/home/home_device_list':
        assert.equal(payload.home_id, 42);
        assert.equal(payload.home_owner, Number(fakeAuth.userId));
        result = {
          device_info: [
            {
              did: 'fixture-sensor',
              name: '客厅温湿度计',
              model: 'miaomiaoce.sensor.fixture',
              spec_type: specType,
              isOnline: true,
            },
          ],
          has_more: false,
        };
        break;
      case '/app/appgateway/miot/appsceneservice/AppSceneService/GetSimpleSceneList':
        result = { manual_scene_info_list: [{ scene_id: 'fixture-scene', name: '晚安' }] };
        break;
      case '/app/miotspec/prop/get': {
        assert.deepEqual(payload.params, [
          { did: 'fixture-sensor', siid: 2, piid: 1 },
          { did: 'fixture-sensor', siid: 2, piid: 2 },
        ]);
        result = [
          {
            did: 'fixture-sensor',
            siid: 2,
            piid: 2,
            code: 0,
            value: 58,
            updateTime: Math.floor(now / 1000),
          },
          {
            did: 'fixture-sensor',
            siid: 2,
            piid: 1,
            code: 0,
            value: 22.3,
            updateTime: Math.floor(now / 1000),
          },
        ];

        return new Response(
          rc4(key, gzipSync(JSON.stringify({ code: 0, result }))).toString('base64'),
        );
      }
      default:
        assert.fail(`Unexpected cloud operation in read-only fixture: ${url.pathname}`);
    }
    return new Response(JSON.stringify({ code: 0, result }));
  };

  const store = new MemoryStore();
  const emitted: Snapshot[] = [];
  const savedAuth: (AuthSession | undefined)[] = [];
  const client = new MijiaClient({ fetch: fetcher, now: () => now, timezone: 'Asia/Makassar' });
  const service = new HomeService(
    store,
    (snapshot) => emitted.push(snapshot),
    async (session) => {
      savedAuth.push(structuredClone(session));
    },
    client,
  );

  await service.init();
  const start = await service.loginStart();
  if ('status' in start) assert.fail('This fixture must begin with a QR challenge');
  assert.match(start.image, /^data:image\/png;base64,/);
  assert.equal(new URL(start.url).hostname, 'c3.account.xiaomi.com');
  assert.ok(start.expiresAt > now);
  assert.equal(service.snapshot.mode, 'disconnected');
  assert.equal(savedAuth.at(-1), undefined);

  const poll = await service.loginPoll(start.id);
  if (poll.status !== 'success') assert.fail('Confirmed QR must finish household synchronization');
  assert.equal(poll.snapshot.mode, 'live');
  assert.deepEqual(poll.snapshot.account, { id: fakeAuth.userId, name: '协议测试昵称' });
  assert.equal(poll.snapshot.homeId, '42');
  assert.equal(poll.snapshot.homes[0].name, '真实协议测试家庭');
  assert.equal(poll.snapshot.homes[0].rooms[0].name, '客厅');
  assert.equal(poll.snapshot.devices[0].did, 'fixture-sensor');
  assert.equal(poll.snapshot.devices[0].roomName, '客厅');
  assert.equal(poll.snapshot.devices[0].specLoaded, true);
  assert.deepEqual(
    poll.snapshot.devices[0].properties.map((property) => [
      property.key,
      property.value,
      property.status,
    ]),
    [
      ['2.1', 22.3, 'ok'],
      ['2.2', 58, 'ok'],
    ],
  );
  assert.deepEqual(poll.snapshot.scenes, [{ id: 'fixture-scene', homeId: '42', name: '晚安' }]);
  assert.ok(poll.snapshot.lastSync);
  assert.equal(client.getSession()?.serviceToken, fakeAuth.serviceToken);
  assert.equal(savedAuth.at(-1)?.serviceToken, fakeAuth.serviceToken);
  assert.equal(savedAuth.at(-1)?.passToken, fakeAuth.passToken);

  const rendererData = JSON.stringify(emitted);
  const ordinaryStorage = JSON.stringify([...store.values]);
  for (const secret of [
    fakeAuth.cUserId,
    fakeAuth.ssecurity,
    fakeAuth.passToken,
    fakeAuth.psecurity,
    fakeAuth.nonce,
    fakeAuth.serviceToken,
    'fixture-private-poll-ticket',
    'fixture-private-callback-ticket',
  ]) {
    assert.equal(rendererData.includes(secret), false, 'Authentication must not enter snapshots');
    assert.equal(
      ordinaryStorage.includes(secret),
      false,
      'Authentication belongs to saveAuth only',
    );
  }
  assert.equal(cloudCalls.length, 4);
  assert.ok(
    cloudCalls.every((call) => !/\/prop\/set|\/miotspec\/action|NewRunScene/.test(call.path)),
  );
  assert.deepEqual(requests.slice(0, 5), [
    { host: 'account.xiaomi.com', path: '/pass/serviceLogin', method: 'GET' },
    { host: 'account.xiaomi.com', path: '/longPolling/loginUrl', method: 'GET' },
    { host: 'c3.lp.account.xiaomi.com', path: '/lp/s', method: 'GET' },
    { host: 'sts.api.mijia.tech', path: '/mijia/sts', method: 'GET' },
    { host: 'api.mijia.tech', path: '/finish', method: 'GET' },
  ]);
});
