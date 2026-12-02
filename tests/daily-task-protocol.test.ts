import assert from 'node:assert/strict';
import test from 'node:test';
import { MijiaClient, type AuthSession, type SpecProperty } from '../electron/protocol';

const auth: AuthSession = {
  userId: '123',
  cUserId: 'cuid',
  ssecurity: 'AAECAwQFBgcICQoLDA0ODw==',
  serviceToken: 'fixture-token',
  deviceId: 'device',
  pass_o: 'fixture',
  ua: 'fixture',
  expireTime: 9999999999999,
  saveTime: 0,
};
const property: SpecProperty = {
  key: '2.1',
  siid: 2,
  piid: 1,
  name: 'on',
  description: '开关',
  service: 'light',
  serviceDescription: '灯',
  format: 'bool',
  access: ['read', 'write'],
};
const query = { did: '1234', siid: 2, piid: 1 };
test('scheduled cloud writes recheck the deadline after session renewal before any outbound fetch', async () => {
  let now = 0,
    calls = 0;
  const client = new MijiaClient({
    now: () => now,
    fetch: async () => {
      calls++;
      return new Response('{}');
    },
  });
  client.setSession({ ...auth, expireTime: 1000 });
  now = 1001;
  client.refreshSession = async () => {
    now = 60001;
    return true;
  };
  await assert.rejects(
    client.writeScheduledProperty(query, true, property, {
      signal: new AbortController().signal,
      beforeWrite: () => {
        if (now >= 60000) throw Error('minute expired');
      },
    }),
    /minute expired/,
  );
  assert.equal(calls, 0);
  client.close();
});
test('an account switch or task abort during session renewal prevents the scheduled fetch', async () => {
  for (const boundary of ['account', 'abort']) {
    let now = 0,
      calls = 0;
    const controller = new AbortController();
    const client = new MijiaClient({
      now: () => now,
      fetch: async () => {
        calls++;
        return new Response('{}');
      },
    });
    client.setSession({ ...auth, expireTime: 1000 });
    now = 1001;
    client.refreshSession = async () => {
      if (boundary === 'account') client.setSession({ ...auth, userId: '456' });
      else controller.abort();
      return true;
    };
    await assert.rejects(
      client.writeScheduledProperty(query, true, property, {
        signal: controller.signal,
        beforeWrite: () => {},
      }),
    );
    assert.equal(calls, 0, boundary);
    client.close();
  }
});
test('scheduled writes never retry an authorization failure or an ambiguous network error', async () => {
  for (const failure of ['auth', 'network']) {
    let calls = 0;
    const client = new MijiaClient({
      fetch: async () => {
        calls++;
        if (failure === 'network') throw Error('ambiguous');
        return new Response('{}', { status: 401 });
      },
    });
    client.setSession(auth);
    await assert.rejects(
      client.writeScheduledProperty(query, true, property, {
        signal: new AbortController().signal,
        beforeWrite: () => {},
      }),
    );
    assert.equal(calls, 1, failure);
    client.close();
  }
});
test('the deadline is checked at fetch after request signing, not only before signing', async () => {
  let now = 0,
    reads = 0,
    calls = 0;
  const client = new MijiaClient({
    now: () => {
      if (++reads >= 2) now = 60001;
      return now;
    },
    fetch: async () => {
      calls++;
      return new Response(JSON.stringify({ code: 0, result: [{ ...query, code: 0 }] }));
    },
  });
  client.setSession(auth);
  reads = 0;
  now = 0;
  await assert.rejects(
    client.writeScheduledProperty(query, true, property, {
      signal: new AbortController().signal,
      beforeWrite: () => {
        if (now >= 60000) throw Error('minute expired');
      },
    }),
  );
  assert.equal(calls, 0);
  client.close();
});
