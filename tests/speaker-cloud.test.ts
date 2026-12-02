import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { SpeakerCloud } from '../electron/protocol/speaker';
import { LoginCookies } from '../electron/protocol/transport';
import type { AuthSession } from '../electron/protocol';

function fixture() {
  let session = {
    userId: 'u1',
    passToken: 'fixture-pass',
    deviceId: 'fixture-id',
    ua: 'fixture-agent',
  } as AuthSession;
  let status = 1,
    fail = false,
    failInInfo = false,
    objectInfo = false,
    phonePlayback = false,
    malformedState = false,
    unauthorizedState = false,
    malformedReceipt = false,
    nestedInfo = false,
    authorizations = 0;
  const calls: { path: string; action?: string }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === 'account.xiaomi.com') {
      authorizations++;
      return new Response(
        '{"code":0,"userId":"u1","nonce":9007199254740993123,"ssecurity":"fixture","location":"https://api2.mina.mi.com/sts"}',
      );
    }
    assert.ok(!new Headers(init?.headers).get('Cookie')?.includes('fixture-pass'));
    if (url.pathname === '/sts') {
      assert.equal(
        url.searchParams.get('clientSign'),
        createHash('sha1').update('nonce=9007199254740993123&fixture').digest('base64'),
      );
      return new Response('{}', {
        headers: { 'set-cookie': 'serviceToken=fixture-mico; Domain=.mina.mi.com; Path=/; Secure' },
      });
    }
    if (url.pathname === '/admin/v2/device_list')
      return Response.json({ code: 0, data: [{ miotDID: 'd1', deviceID: 'speaker-1' }] });
    const data = new URLSearchParams(String(init?.body));
    const message = JSON.parse(data.get('message')!);
    calls.push({ path: url.pathname, action: message.action });
    assert.equal(data.get('deviceId'), 'speaker-1');
    if (fail) return Response.json({ code: 0, data: { code: 5 } });
    if (message.action && (!phonePlayback || message.media === 'common'))
      status = message.action === 'play' ? 1 : 2;
    if (message.action && malformedReceipt) return new Response('{"code":0,"data":');
    if (!message.action && unauthorizedState) {
      unauthorizedState = false;
      return new Response('<html>Unauthorized</html>', { status: 401 });
    }
    if (!message.action && malformedState) {
      malformedState = false;
      return Response.json({ code: 0, data: { code: 0, info: '{"status":' } });
    }
    const info = message.action
      ? { code: failInInfo ? 5 : 0 }
      : {
          status: objectInfo
            ? String(status)
            : phonePlayback && message.media === 'app_ios'
              ? 0
              : status,
          volume: 17,
        };
    return Response.json({
      code: 0,
      data: {
        code: 0,
        info: objectInfo
          ? info
          : nestedInfo
            ? JSON.stringify(JSON.stringify(info))
            : JSON.stringify(info),
      },
    });
  };
  return {
    cloud: new SpeakerCloud(() => session, fetcher),
    calls,
    authorizations: () => authorizations,
    breakReceipt: () => {
      malformedReceipt = true;
    },
    breakNextRead: () => {
      malformedState = true;
    },
    expireSpeakerToken: () => {
      unauthorizedState = true;
    },
    wrapInfo: () => {
      nestedInfo = true;
    },
    playFromPhone: () => {
      phonePlayback = true;
      status = 1;
    },
    fail: () => {
      fail = true;
    },
    failInInfo: () => {
      failInInfo = true;
    },
    setObjectStatus: (next: number) => {
      objectInfo = true;
      status = next;
    },
    changeAccount: () => {
      session = { ...session, userId: 'u2' };
    },
  };
}

test('dedicated speaker service signs exact 64-bit nonce, maps the current account device and reads real player state', async () => {
  const f = fixture();
  assert.equal((await f.cloud.player('d1')).status, 1);
  await f.cloud.player('d1', 'pause');
  assert.equal((await f.cloud.player('d1')).status, 2);
  await f.cloud.player('d1', 'play');
  assert.equal((await f.cloud.player('d1')).status, 1);
  assert.deepEqual(
    f.calls.filter((c) => c.action).map((c) => c.action),
    ['pause', 'play'],
  );
});
test('phone playback reports its active state and can be paused and resumed', async () => {
  const f = fixture();
  f.playFromPhone();
  assert.equal((await f.cloud.state('d1', false)).status, 1);
  await f.cloud.player('d1', 'pause');
  assert.equal((await f.cloud.state('d1', false)).status, 2);
  await f.cloud.player('d1', 'play');
  assert.equal((await f.cloud.state('d1', false)).status, 1);
});
test('speaker state accepts an object response with a textual stopped status and checks the inner command result', async () => {
  const f = fixture();
  f.setObjectStatus(3);
  assert.deepEqual(await f.cloud.state('d1', false), { status: 3, volume: 17 });
  f.failInInfo();
  await assert.rejects(f.cloud.player('d1', 'play'), /未接受/);
  assert.equal(f.calls.filter((c) => c.action).length, 1);
});
test('speaker command failures never retry and unknown device never receives a control', async () => {
  const f = fixture();
  await assert.rejects(f.cloud.player('other', 'pause'), /没有匹配/);
  assert.equal(f.calls.length, 0);
  f.fail();
  await assert.rejects(f.cloud.player('d1', 'pause'), /未接受/);
  assert.equal(f.calls.filter((c) => c.action).length, 1);
  f.changeAccount();
  await assert.rejects(f.cloud.player('d1'), /授权/);
});
test('malformed playback acknowledgements leave confirmation to readback without resending the action', async () => {
  const f = fixture();
  f.breakReceipt();
  await f.cloud.player('d1', 'pause');
  f.breakNextRead();
  assert.equal((await f.cloud.state('d1', false)).status, 2);
  assert.deepEqual(
    f.calls.map((call) => call.action),
    ['pause', undefined, undefined],
  );
});
test('a non-JSON 401 renews speaker authorization and the next read accepts a nested player response', async () => {
  const f = fixture();
  f.expireSpeakerToken();
  f.wrapInfo();
  assert.equal((await f.cloud.state('d1', false)).status, 1);
  assert.equal(f.authorizations(), 2);
  assert.deepEqual(
    f.calls.map((call) => call.action),
    [undefined, undefined],
  );
});
test('speaker callback allowlist rejects external destinations without leaking account cookies', async () => {
  const session = {
    userId: 'u1',
    passToken: 'fixture',
    deviceId: 'fixture',
    ua: 'fixture',
  } as AuthSession;
  let count = 0;
  const cloud = new SpeakerCloud(
    () => session,
    async () => {
      count++;
      return Response.json({ code: 0, userId: 'u1', location: 'https://untrusted.example/sts' });
    },
  );
  await assert.rejects(cloud.player('d1'), /登录地址无效/);
  assert.equal(count, 1);
  const jar = new LoginCookies();
  jar.absorb(
    new Response('', {
      headers: { 'set-cookie': 'serviceToken=fixture; Domain=.mina.mi.com; Path=/' },
    }),
    new URL('https://api2.mina.mi.com/sts'),
  );
  assert.equal(
    jar.find('serviceToken'),
    undefined,
    'Mijia cookie scope is not widened by speaker support',
  );
});
