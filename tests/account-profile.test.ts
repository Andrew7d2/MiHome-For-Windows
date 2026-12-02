import test from 'node:test';
import assert from 'node:assert/strict';
import { MijiaClient, ProtocolError, type AuthSession } from '../electron/protocol';

const auth: AuthSession = {
  userId: '123',
  cUserId: 'fixture-cuid',
  serviceToken: 'fixture-mijia-token',
  passToken: 'fixture-pass-token',
  ssecurity: 'AAECAwQFBgcICQoLDA0ODw==',
  ua: 'fixture-agent',
  deviceId: 'fixture-device',
  pass_o: 'fixture-pass-o',
  expireTime: 9_999_999_999_999,
  saveTime: 0,
};
const json = (data: unknown) => new Response('&&&START&&&' + JSON.stringify({ code: 0, data }));
const mockFetch = (
  handler: (url: string, init: RequestInit) => Response | Promise<Response>,
): typeof fetch =>
  (async (url: Parameters<typeof fetch>[0], init?: RequestInit) =>
    handler(String(url), init ?? {})) as typeof fetch;

test('account profile uses the exact official read-only endpoint and minimal account cookies', async () => {
  let calls = 0;
  const client = new MijiaClient({
    fetch: mockFetch((url, init) => {
      calls++;
      assert.equal(url, 'https://account.xiaomi.com/pass2/profile/home?userId=123');
      assert.equal(init.method, undefined);
      assert.equal(init.redirect, 'manual');
      assert.equal(
        new Headers(init.headers).get('cookie'),
        'userId=123; cUserId=fixture-cuid; passToken=fixture-pass-token',
      );
      assert.ok(!JSON.stringify(init).includes(auth.serviceToken));
      return json({
        userId: '123',
        nickName: '米家用户',
        safePhone: 'not-for-renderer',
        safeEmail: 'not-for-renderer',
        icon: 'private-metadata',
      });
    }),
  });
  client.setSession(auth);
  assert.deepEqual(await client.getAccountProfile(), { id: '123', name: '米家用户' });
  assert.equal(calls, 1);
  assert.deepEqual(client.getSession(), auth);
});

test('unset nickname remains empty instead of inventing an account nickname', async () => {
  for (const nickName of [null, undefined, '', '   ']) {
    const client = new MijiaClient({ fetch: mockFetch(() => json({ userId: 123, nickName })) });
    client.setSession(auth);
    assert.deepEqual(await client.getAccountProfile(), { id: '123', name: '' });
  }
});

test('missing profile credentials never trigger login, network or session changes', async () => {
  let calls = 0;
  const client = new MijiaClient({
    fetch: mockFetch(() => {
      calls++;
      return json({});
    }),
  });
  await assert.rejects(client.getAccountProfile(), (e: ProtocolError) => e.kind === 'auth');
  client.setSession({ ...auth, passToken: undefined });
  await assert.rejects(client.getAccountProfile(), (e: ProtocolError) => e.kind === 'unsupported');
  assert.equal(calls, 0);
  assert.equal(client.getSession()?.serviceToken, auth.serviceToken);
});

test('mismatched identity, malformed nickname and private server error details are rejected', async () => {
  const replies = [
    json({ userId: 'different', nickName: 'another account' }),
    json({ userId: '123', nickName: { private: 'secret' } }),
    json({ userId: '123', nickName: 'a'.repeat(201) }),
    new Response(JSON.stringify({ code: 70016, description: 'private-server-token' })),
    new Response('private-server-token', { status: 401 }),
    new Response('', { status: 302, headers: { location: 'https://untrusted.example/private' } }),
  ];
  for (const response of replies) {
    let calls = 0;
    const client = new MijiaClient({
      fetch: mockFetch(() => {
        calls++;
        return response;
      }),
    });
    client.setSession(auth);
    await assert.rejects(
      client.getAccountProfile(),
      (e: ProtocolError) => e.kind === 'response' && !/private|secret|token/.test(e.message),
    );
    assert.equal(calls, 1);
    assert.deepEqual(client.getSession(), auth);
  }
});

test('account changes cancel profile reads and cannot return the previous account nickname', async () => {
  let release!: (response: Response) => void;
  const client = new MijiaClient({
    fetch: mockFetch(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    ),
  });
  client.setSession(auth);
  const pending = client.getAccountProfile();
  const rejected = assert.rejects(pending, (e: ProtocolError) => e.kind === 'cancelled');
  client.setSession({ ...auth, userId: '456' });
  release(json({ userId: '123', nickName: 'old account' }));
  await rejected;
  assert.equal(client.getSession()?.userId, '456');
});

test('profile requests bound response size and never expose raw network errors', async () => {
  for (const fetcher of [
    mockFetch(() => new Response('a'.repeat(128 * 1024 + 1))),
    mockFetch(() => {
      throw new Error('https://account.xiaomi.com/?passToken=private');
    }),
  ]) {
    const client = new MijiaClient({ fetch: fetcher });
    client.setSession(auth);
    await assert.rejects(
      client.getAccountProfile(),
      (e: ProtocolError) => !/private|passToken/.test(e.message),
    );
  }
});
