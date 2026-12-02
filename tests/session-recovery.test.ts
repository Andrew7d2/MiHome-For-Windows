import test from 'node:test';
import assert from 'node:assert/strict';
import { MijiaClient, ProtocolError, type AuthSession } from '../electron/protocol';

const session: AuthSession = {
  userId: '123',
  cUserId: 'fixture-cuid',
  ssecurity: 'AAECAwQFBgcICQoLDA0ODw==',
  serviceToken: 'old-token',
  passToken: 'fixture-pass',
  deviceId: 'fixture-device',
  pass_o: 'fixture-o',
  ua: 'fixture-agent',
  saveTime: 1000,
  expireTime: 30 * 86400_000,
};
const homes = { homelist: [{ id: '1', uid: '123', name: '恢复的家庭', dids: [], roomlist: [] }] };
const cloud = (result: unknown) => new Response(JSON.stringify({ code: 0, result }));
function fixture(
  options: {
    expired?: boolean;
    badRenewal?: boolean;
    cloudAuth?: number;
    failNetwork?: boolean;
    rejectFresh?: boolean;
    passportStatus?: number;
    rotatedPass?: boolean;
    returnedUser?: string;
    onRenewed?: (value: AuthSession) => Promise<void>;
    beforePassport?: () => Promise<void>;
  } = {},
) {
  let now = 12 * 3600_000;
  const counts = { cloud: 0, passport: 0, sts: 0 };
  const client = new MijiaClient({
    now: () => now,
    onSessionRenewed: options.onRenewed,
    fetch: async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/pass/serviceLogin') {
        counts.passport++;
        await options.beforePassport?.();
        if (options.failNetwork) throw Error('private-transport-error');
        if (options.passportStatus) return new Response('', { status: options.passportStatus });
        return new Response(
          '&&&START&&&' +
            JSON.stringify(
              options.badRenewal
                ? { code: 70016 }
                : {
                    code: 0,
                    ssecurity: session.ssecurity,
                    userId: options.returnedUser ?? session.userId,
                    cUserId: session.cUserId,
                    location: 'https://sts.api.mijia.tech/renew',
                  },
            ),
          {
            headers: options.rotatedPass
              ? { 'set-cookie': 'passToken=rotated-pass; Path=/; Domain=.xiaomi.com' }
              : {},
          },
        );
      }
      if (url.pathname === '/renew') {
        counts.sts++;
        return new Response('ok', {
          headers: { 'set-cookie': 'serviceToken=new-token; Domain=.mijia.tech; Path=/' },
        });
      }
      counts.cloud++;
      const token = new Headers(init?.headers).get('cookie') ?? '';
      if (options.rejectFresh || !token.includes('serviceToken=new-token')) {
        if (options.cloudAuth) return new Response(JSON.stringify({ code: options.cloudAuth }));
        return new Response('', { status: 401 });
      }
      return cloud(url.pathname.endsWith('gethome_merged') ? homes : {});
    },
  });
  client.setSession({ ...session, expireTime: options.expired ? 1 : session.expireTime });
  return {
    client,
    counts,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

test('a saved login rejected after a night renews once and restores homes without QR', async () => {
  const { client, counts } = fixture();
  try {
    assert.equal((await client.listHomes())[0].name, '恢复的家庭');
    assert.deepEqual(counts, { cloud: 2, passport: 1, sts: 1 });
    assert.equal(client.getSession()?.serviceToken, 'new-token');
  } finally {
    client.close();
  }
});

test('proactive expiration renewal does not cancel the household call that initiated it', async () => {
  const { client, counts } = fixture({ expired: true });
  try {
    assert.equal((await client.listHomes()).length, 1);
    assert.equal(counts.passport, 1);
  } finally {
    client.close();
  }
});

test('concurrent household reads share a request and return independent catalogues', async () => {
  const { client, counts } = fixture();
  try {
    const results = await Promise.all(Array.from({ length: 6 }, () => client.listHomes()));
    assert.ok(results.every((rows) => rows.length === 1));
    assert.equal(counts.passport, 1);
    assert.equal(counts.sts, 1);
    assert.equal(counts.cloud, 2);
    results[0][0].name = 'changed by caller';
    assert.equal(results[1][0].name, '恢复的家庭');
  } finally {
    client.close();
  }
});

test('independent cloud reads share renewal after simultaneous authentication failures', async () => {
  const { client, counts } = fixture();
  try {
    const results = await Promise.all(Array.from({ length: 6 }, () => client.checkSession()));
    assert.ok(results.every(Boolean));
    assert.deepEqual(counts, { cloud: 12, passport: 1, sts: 1 });
  } finally {
    client.close();
  }
});

test('a freshly renewed credential rejected again stops after one read replay', async () => {
  const { client, counts } = fixture({ rejectFresh: true });
  try {
    await assert.rejects(client.listHomes(), (e: ProtocolError) => e.kind === 'auth');
    assert.deepEqual(counts, { cloud: 2, passport: 1, sts: 1 });
  } finally {
    client.close();
  }
});

for (const failNetwork of [false, true])
  test(`failed renewal cools down and becomes retryable: network=${failNetwork}`, async () => {
    const { client, counts, advance } = fixture({ badRenewal: !failNetwork, failNetwork });
    try {
      const kind = failNetwork ? 'network' : 'auth';
      for (let i = 0; i < 3; i++)
        await assert.rejects(
          client.listHomes(),
          (e: ProtocolError) => e.kind === kind && !e.message.includes('private-transport'),
        );
      assert.equal(counts.passport, 1);
      advance(30_001);
      await assert.rejects(client.listHomes(), (e: ProtocolError) => e.kind === kind);
      assert.equal(counts.passport, 2);
    } finally {
      client.close();
    }
  });

test('login service outage stays a network error and does not discard the account', async () => {
  const { client } = fixture({ passportStatus: 503 });
  try {
    await assert.rejects(client.listHomes(), (e: ProtocolError) => e.kind === 'network');
    assert.equal(client.getSession()?.userId, session.userId);
  } finally {
    client.close();
  }
});

test('rotated login cookie is persisted before the recovered home read completes', async () => {
  const saved: AuthSession[] = [];
  const { client } = fixture({
    rotatedPass: true,
    onRenewed: async (value) => {
      saved.push(value);
    },
  });
  try {
    await client.listHomes();
    assert.equal(saved.length, 1);
    assert.equal(saved[0].serviceToken, 'new-token');
    assert.equal(saved[0].passToken, 'rotated-pass');
    saved[0].serviceToken = 'mutated callback copy';
    assert.equal(client.getSession()?.serviceToken, 'new-token');
  } finally {
    client.close();
  }
});

test('renewal cannot replace the signed-in identity with a different account', async () => {
  const saved: AuthSession[] = [];
  const { client, counts } = fixture({
    returnedUser: '456',
    onRenewed: async (value) => {
      saved.push(value);
    },
  });
  try {
    await assert.rejects(client.listHomes(), (e: ProtocolError) => e.kind === 'cancelled');
    assert.equal(client.getSession()?.userId, session.userId);
    assert.equal(counts.sts, 0);
    assert.equal(saved.length, 0);
  } finally {
    client.close();
  }
});

for (const mode of ['logout', 'switch', 'home'] as const)
  test(`cancelling a pending renewal cannot restore stale state: ${mode}`, async () => {
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const saved: AuthSession[] = [];
    const { client } = fixture({
      beforePassport: async () => {
        entered();
        await blocked;
      },
      onRenewed: async (value) => {
        saved.push(value);
      },
    });
    try {
      const pending = assert.rejects(
        client.listHomes(),
        (e: ProtocolError) => e.kind === 'cancelled',
      );
      await started;
      if (mode === 'home') client.cancelPendingRequests();
      else client.setSession(mode === 'switch' ? { ...session, userId: '456' } : undefined);
      release();
      await pending;
      assert.equal(
        client.getSession()?.userId,
        mode === 'switch' ? '456' : mode === 'home' ? session.userId : undefined,
      );
      assert.equal(saved.length, 0);
    } finally {
      release();
      client.close();
    }
  });

for (const code of [-3, -6, -7])
  test(`cloud auth code ${code} can renew before local expiry`, async () => {
    const { client } = fixture({ cloudAuth: code });
    try {
      assert.equal((await client.listHomes()).length, 1);
    } finally {
      client.close();
    }
  });

test('invalid renewal remains bounded and retains the account credential', async () => {
  const { client, counts } = fixture({ badRenewal: true });
  try {
    await assert.rejects(client.listHomes(), (e: ProtocolError) => e.kind === 'auth');
    assert.equal(counts.passport, 1);
    assert.equal(client.getSession()?.userId, session.userId);
    assert.equal(counts.cloud, 1);
  } finally {
    client.close();
  }
});

test('a device write rejected by auth never replays or enters a renewal loop', async () => {
  const { client, counts } = fixture();
  try {
    await assert.rejects(
      client.writeProperty({ did: '1234', siid: 2, piid: 1 }, true, {
        key: '2.1',
        siid: 2,
        piid: 1,
        name: 'on',
        description: '开关',
        service: 'light',
        serviceDescription: '灯',
        format: 'bool',
        access: ['read', 'write'],
      }),
      (e: ProtocolError) => e.kind === 'auth',
    );
    assert.equal(counts.cloud, 1);
    assert.equal(counts.passport, 0);
  } finally {
    client.close();
  }
});
