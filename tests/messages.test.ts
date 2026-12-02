import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeHomeMessages, normalizeSceneHistory } from '../electron/protocol/messages';
import { HomeService } from '../electron/service';
import { MijiaClient, type AuthSession } from '../electron/protocol';
import { rc4, signedNonce } from '../electron/protocol/crypto';
import { Store } from '../electron/store';
import { demoSnapshot } from '../shared/demo';

const now = 1_800_000_000_000;
const row = {
  msg_id: 1,
  home_id: 'h1',
  did: 'd1',
  title: '卧室门',
  content: '超时未关',
  ctime: now / 1000 - 100,
  is_new: 1,
};
test('Cloud messages retain only current household and current-device fallback, never other homes', () => {
  const result = normalizeHomeMessages(
    {
      messages: [
        row,
        { ...row, msg_id: 2, home_id: 'h2' },
        { ...row, msg_id: 3, home_id: undefined },
        { ...row, msg_id: 4, home_id: undefined, did: 'unknown' },
      ],
    },
    'h1',
    ['d1'],
    now,
  );
  assert.deepEqual(
    result.map((message) => message.id),
    ['cloud:h1:1', 'cloud:h1:3'],
  );
  assert.equal(result[0].read, false);
  assert.equal(result[0].level, 'warning');
  assert.equal(result[0].at, now - 100000);
});
test('Scene logs belong to explicit household, messages dedupe and validate timestamps/text', () => {
  const result = normalizeHomeMessages(
    {
      messages: [
        row,
        row,
        { ...row, msg_id: 2, did: '', title: '场景日志', content: '执行成功', is_new: 0 },
        { ...row, msg_id: 3, ctime: Infinity },
        { ...row, msg_id: 4, ctime: now / 1000 + 3600 },
        { ...row, msg_id: 5, title: '', content: '' },
      ],
    },
    'h1',
    ['d1'],
    now,
  );
  assert.equal(result.length, 2);
  assert.equal(result[1].category, '场景日志');
  assert.equal(result[1].read, true);
  assert.deepEqual(normalizeHomeMessages(null, 'h1', [], now), []);
});
test('message read flags accept explicit numeric, string and boolean values without guessing unknown flags', () => {
  for (const [is_new, read] of [
    [0, true],
    ['0', true],
    [false, true],
    [1, false],
    ['1', false],
    [true, false],
    [undefined, undefined],
    [null, undefined],
    ['false', undefined],
    ['unknown', undefined],
    [2, undefined],
    [{}, undefined],
  ]) {
    const result = normalizeHomeMessages([{ ...row, is_new }], 'h1', ['d1'], now);
    assert.equal(result[0].read, read);
  }
});
test('zero-home notification summaries use nested body scope and device IDs safely', () => {
  for (const home_id of [0, '0', '', undefined]) {
    const records = [
      {
        ...row,
        msg_id: 1,
        home_id,
        params: JSON.stringify({ body: { home_id: 'h1', did: 'd1' } }),
      },
      { ...row, msg_id: 2, home_id, did: '', params: { body: { home_id: 'h1', did: 'd1' } } },
      {
        ...row,
        msg_id: 3,
        home_id,
        did: 'unknown',
        params: { body: { home_id: 'h1', did: 'unknown' } },
      },
      { ...row, msg_id: 4, home_id, params: { body: { home_id: 'h2', did: 'd1' } } },
      { ...row, msg_id: 5, home_id, did: '', type: 13, params: '{}' },
      { ...row, msg_id: 6, home_id, params: '{}' },
    ];
    assert.deepEqual(
      normalizeHomeMessages(records, 'h1', ['d1'], now).map((message) => message.id),
      ['cloud:h1:1', 'cloud:h1:2', 'cloud:h1:3', 'cloud:h1:6'],
    );
  }
});
test('conflicting nested home/device identities and malformed identifiers never cross household boundaries', () => {
  const records = [
    { ...row, params: { body: { home_id: 'h2', did: 'd1' } } },
    { ...row, params: { home_id: 'h2', body: { home_id: 'h1', did: 'd1' } } },
    { ...row, params: { body: { home_id: 'h1', did: 'another-device' } } },
    { ...row, home_id: 0, did: 'unknown', params: {} },
    { ...row, home_id: 0, did: {}, params: { body: { home_id: 'h1', did: 'd1' } } },
    { ...row, home_id: 0, did: '', params: { body: { home_id: 'h1', did: ['d1'] } } },
    { ...row, home_id: 0, params: { body: { home_id: 'h1\nforged', did: 'd1' } } },
    { ...row, home_id: 0, params: { body: { home_id: 'h2', did: 'd1' } } },
  ];
  assert.deepEqual(normalizeHomeMessages(records, 'h1', ['d1'], now), []);
});
test('bounded malformed params cannot invent scope for unknown devices or unscoped scene summaries', () => {
  for (const params of [
    '{',
    ' '.repeat(16_385),
    [],
    { body: 'invalid' },
    Object.fromEntries(Array.from({ length: 65 }, (_, i) => [i, i])),
  ]) {
    assert.deepEqual(
      normalizeHomeMessages([{ ...row, home_id: 0, did: '', type: 13, params }], 'h1', ['d1'], now),
      [],
    );
  }
  const result = normalizeHomeMessages(
    [
      {
        ...row,
        home_id: 0,
        did: '',
        params: { body: JSON.stringify({ home_id: 'h1', did: 'd1' }) },
      },
    ],
    'h1',
    ['d1'],
    now,
  );
  assert.equal(result[0].deviceId, 'd1');
});
test('Message reads that finish after a household change are discarded without hardware commands', async () => {
  let finish!: (value: unknown) => void;
  let writes = 0;
  const client = {
    getHomeMessages: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
    writeProperty: () => {
      writes++;
    },
  } as unknown as MijiaClient;
  const service = new HomeService(
    new Store('fixture-unused-messages'),
    () => {},
    async () => {},
    client,
  );
  service.snapshot = { ...demoSnapshot(), mode: 'live', homeId: 'h1' };
  const pending = service.messages();
  service.snapshot.homeId = 'h2';
  finish([row]);
  assert.deepEqual(await pending, []);
  assert.equal(writes, 0);
  service.snapshot.mode = 'disconnected';
  assert.deepEqual(await service.messages(), []);
});

const scene = {
  homeId: 101,
  userSceneId: 1731231401335251234,
  time: now / 1000 - 10,
  name: '卧室灯开',
  status: 'completed',
  msg: [{ error: 0, local_error: 0 }],
};

test('scene history requires its own explicit matching household even when endpoint ignores home_id', () => {
  const records = [
    scene,
    scene,
    { ...scene, homeId: 202 },
    { ...scene, homeId: 0 },
    { ...scene, homeId: undefined },
    { ...scene, home_id: 202 },
    { ...scene, homeId: [] },
    { ...scene, time: null },
    { ...scene, time: now / 1000 + 3600 },
    { ...scene, noRecordLog: true },
    { ...scene, name: '' },
  ];
  const result = normalizeSceneHistory({ history: records }, '101', now);
  assert.equal(result.length, 1);
  assert.equal(result[0].homeId, '101');
  assert.equal(result[0].category, '场景日志');
  assert.equal(result[0].body, '执行成功');
  assert.equal(result[0].read, undefined);
  assert.equal(normalizeSceneHistory({ history: records }, '202', now).length, 1);
});

test('scene outcomes distinguish explicit failures and unknown results and bound records', () => {
  for (const [patch, body, level] of [
    [{ msg: [{ error: -1 }] }, '执行失败或部分动作失败', 'warning'],
    [{ msg: [{ error: 0, local_error: -1 }] }, '执行失败或部分动作失败', 'warning'],
    [{ msg: [{ error: 0, origCode: -1 }] }, '执行失败或部分动作失败', 'warning'],
    [{ msg: [], status: 'running' }, '正在执行', 'info'],
    [{ msg: [], status: 'completed' }, '执行完成', 'info'],
    [{ msg: [{}], status: undefined }, '执行记录', 'info'],
  ] as const) {
    const result = normalizeSceneHistory({ history: [{ ...scene, ...patch }] }, '101', now);
    assert.equal(result[0].body, body);
    assert.equal(result[0].level, level);
  }
  const bounded = normalizeSceneHistory(
    { history: Array.from({ length: 600 }, (_, i) => ({ ...scene, time: scene.time - i })) },
    '101',
    now,
  );
  assert.equal(bounded.length, 500);
  const collision = normalizeSceneHistory(
    { history: [scene, { ...scene, name: '另一个场景' }] },
    '101',
    now,
  );
  assert.equal(collision.length, 2, 'rounded upstream scene IDs cannot merge distinct events');
});

const auth: AuthSession = {
  userId: '123',
  cUserId: 'fixture-cuid',
  serviceToken: 'fixture-token',
  ssecurity: 'AAECAwQFBgcICQoLDA0ODw==',
  ua: 'fixture-agent',
  deviceId: 'fixture-device',
  pass_o: 'fixture-pass-o',
  expireTime: 9_999_999_999_999,
  saveTime: 0,
};
function messageClient(fail: string[] = [], malformed: string[] = []) {
  const calls: { path: string; payload: Record<string, unknown> }[] = [];
  const client = new MijiaClient({
    now: () => now,
    fetch: (async (input, init) => {
      const path = new URL(String(input)).pathname.replace(/^\/app/, '');
      const form = new URLSearchParams(String(init?.body));
      const key = Buffer.from(signedNonce(auth.ssecurity, form.get('_nonce')!), 'base64');
      const payload = JSON.parse(rc4(key, Buffer.from(form.get('data')!, 'base64')).toString());
      calls.push({ path, payload });
      assert.ok(
        !/set|action|RunScene|mark|read_msg/.test(path),
        'notification refresh never writes',
      );
      if (fail.includes(path)) return new Response('unavailable', { status: 503 });
      if (malformed.includes(path))
        return new Response(JSON.stringify({ code: 0, result: { changedField: [] } }));
      const result =
        path === '/v2/homeroom/gethome_merged'
          ? { homelist: [{ id: '101', name: '家', uid: '123', roomlist: [], dids: ['d1'] }] }
          : path === '/scene/history'
            ? { history: [scene, { ...scene, homeId: 202 }] }
            : {
                messages: [
                  { ...row, home_id: 0 },
                  { ...row, msg_id: 2, home_id: '202' },
                  { ...row, msg_id: 3, home_id: 0, did: '', params: {}, type: 13 },
                ],
              };
      return new Response(JSON.stringify({ code: 0, result }));
    }) as typeof fetch,
  });
  client.setSession(auth);
  return { client, calls };
}

test('client merges true device notices and scene executions and filters ignored household request scopes', async () => {
  const { client, calls } = messageClient();
  const result = await client.getHomeMessages('101', ['d1']);
  assert.equal(result.length, 2);
  assert.deepEqual(
    result.map((m) => m.category),
    ['场景日志', '设备通知'],
  );
  assert.ok(result.every((m) => m.homeId === '101'));
  assert.deepEqual(calls.find((c) => c.path === '/scene/history')?.payload, {
    home_id: 101,
    uid: 123,
    owner_uid: 123,
    command: 'history',
    limit: 100,
  });
  assert.equal(calls.filter((c) => c.path === '/scene/history').length, 1);
});

test('one failed source retains successful messages and explicitly warns; both failures reject', async () => {
  for (const path of ['/scene/history', '/v2/message/v2/typelist']) {
    const { client } = messageClient([path]);
    const result = await client.getHomeMessages('101', ['d1']);
    assert.equal(result.length, 2);
    const warning = result.find((m) => m.category === '同步提示');
    assert.ok(warning);
    assert.equal(warning.read, true);
    assert.equal(warning.level, 'warning');
    assert.ok(
      result.some((m) => m.category === (path === '/scene/history' ? '设备通知' : '场景日志')),
    );
  }
  const { client } = messageClient(['/scene/history', '/v2/message/v2/typelist']);
  await assert.rejects(client.getHomeMessages('101', ['d1']), /暂时无法同步米家通知/);
});

test('missing source arrays warn rather than silently pretending the household has no notifications', async () => {
  for (const path of ['/scene/history', '/v2/message/v2/typelist']) {
    const { client } = messageClient([], [path]);
    const result = await client.getHomeMessages('101', ['d1']);
    assert.ok(result.some((m) => m.category === '同步提示'));
    assert.ok(result.some((m) => m.category !== '同步提示'));
  }
  const { client } = messageClient([], ['/scene/history', '/v2/message/v2/typelist']);
  await assert.rejects(client.getHomeMessages('101', ['d1']), /暂时无法同步米家通知/);
});
