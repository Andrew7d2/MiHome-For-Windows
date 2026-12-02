import test from 'node:test';
import assert from 'node:assert/strict';
import { MijiaClient, SPEC_CACHE_TTLS } from '../electron/protocol/client';
import { ProtocolError } from '../electron/protocol/types';

const type = 'urn:miot-spec-v2:device:light:0000A001:fixture-light:1';
const nextType = 'urn:miot-spec-v2:device:light:0000A001:fixture-light:2';
const model = 'fixture.light.one';
function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status });
}
function specification(specType = type) {
  return {
    type: specType,
    description: '灯',
    services: [
      {
        iid: 2,
        type: 'urn:miot-spec-v2:service:light:00007802:fixture:1',
        properties: [
          {
            iid: 1,
            type: 'urn:miot-spec-v2:property:on:00000006:fixture:1',
            description: '开关',
            format: 'bool',
            access: ['read', 'write'],
          },
        ],
      },
    ],
  };
}
function entry(entryModel = model, specType = type, version = 1, status = 'released') {
  return { model: entryModel, type: specType, version, status };
}
function fetcher(
  handler: (url: URL, init: RequestInit) => Response | Promise<Response>,
): typeof fetch {
  return (async (url: Parameters<typeof fetch>[0], init?: RequestInit) =>
    handler(new URL(String(url)), init ?? {})) as typeof fetch;
}
function expectKind(kind: ProtocolError['kind'], code?: number) {
  return (error: unknown) => {
    assert.ok(error instanceof ProtocolError);
    assert.equal(error.kind, kind);
    if (code !== undefined) assert.equal(error.code, code);
    return true;
  };
}

test('specification requests coalesce by exact model and type, with independent safe clones', async () => {
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const client = new MijiaClient({
    fetch: fetcher(async (url, init) => {
      calls++;
      assert.equal(new Headers(init.headers).has('cookie'), false);
      await gate;
      return json(specification(url.searchParams.get('type')!));
    }),
  });
  const one = client.getSpec({ model, specType: type });
  const two = client.getSpec({ model, specType: type });
  assert.equal(calls, 1);
  release();
  const [a, b] = await Promise.all([one, two]);
  a.properties[0].description = 'modified';
  assert.equal(b.properties[0].description, '开关');
  assert.equal((await client.getSpec({ model, specType: type })).properties[0].description, '开关');
  await client.getSpec({ model, specType: nextType });
  await client.getSpec({ model: 'fixture.light.two', specType: type });
  assert.equal(calls, 3);
});

test('different models share the initial directory Promise and pick the newest released type', async () => {
  let directories = 0;
  let specifications = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const client = new MijiaClient({
    fetch: fetcher(async (url) => {
      if (url.pathname.endsWith('/instances')) {
        directories++;
        await gate;
        return json({
          instances: [
            entry(),
            entry(model, nextType, 2),
            entry(model, type, 3, 'debug'),
            entry('fixture.light.two'),
          ],
        });
      }
      specifications++;
      return json(specification(url.searchParams.get('type')!));
    }),
  });
  const one = client.getSpec({ model });
  const two = client.getSpec({ model: 'fixture.light.two' });
  assert.equal(directories, 1);
  release();
  const [a, b] = await Promise.all([one, two]);
  assert.equal(a.specType, nextType);
  assert.equal(b.specType, type);
  assert.equal(specifications, 2);
});

test('directory failures cool down globally across models and recover after their short TTL', async () => {
  let now = 0;
  let directories = 0;
  const client = new MijiaClient({
    now: () => now,
    fetch: fetcher((url) => {
      if (url.pathname.endsWith('/instances')) {
        directories++;
        return directories === 1
          ? json({}, 503)
          : json({ instances: [entry(), entry('fixture.light.two')] });
      }
      return json(specification());
    }),
  });
  const result = await Promise.allSettled([
    client.getSpec({ model }),
    client.getSpec({ model: 'fixture.light.two' }),
  ]);
  assert.equal(
    result.every((item) => item.status === 'rejected' && expectKind('network', 503)(item.reason)),
    true,
  );
  await assert.rejects(
    client.getSpec({ model: 'fixture.light.three' }),
    expectKind('network', 503),
  );
  assert.equal(directories, 1);
  now += SPEC_CACHE_TTLS.transient;
  assert.equal((await client.getSpec({ model })).model, model);
  assert.equal(directories, 2);
});

test('empty or malformed directories remain temporary response errors instead of unsupported models', async () => {
  for (const content of [
    { instances: [] },
    { instances: [{}] },
    { instances: 'invalid' },
    { instances: [entry('fixture.other.valid'), entry(model, 'invalid-type')] },
  ]) {
    let now = 0;
    let calls = 0;
    const client = new MijiaClient({
      now: () => now,
      fetch: fetcher((url) => {
        calls++;
        return url.pathname.endsWith('/instances')
          ? json(now ? { instances: [entry()] } : content)
          : json(specification());
      }),
    });
    await assert.rejects(client.getSpec({ model }), expectKind('response'));
    await assert.rejects(client.getSpec({ model }), expectKind('response'));
    assert.equal(calls, 1);
    now = SPEC_CACHE_TTLS.transient;
    await client.getSpec({ model });
    assert.equal(calls, 3);
  }
});

test('unsupported models have a longer finite cooldown and a refreshed directory discovers later support', async () => {
  let now = 0;
  let calls = 0;
  const client = new MijiaClient({
    now: () => now,
    fetch: fetcher((url) => {
      calls++;
      if (url.pathname.endsWith('/instances'))
        return json({ instances: [entry(), ...(now ? [entry('fixture.light.new')] : [])] });
      return json(specification());
    }),
  });
  await assert.rejects(client.getSpec({ model: 'fixture.light.new' }), expectKind('unsupported'));
  now = SPEC_CACHE_TTLS.transient;
  await assert.rejects(client.getSpec({ model: 'fixture.light.new' }), expectKind('unsupported'));
  assert.equal(calls, 1);
  now = SPEC_CACHE_TTLS.catalogue;
  assert.equal((await client.getSpec({ model: 'fixture.light.new' })).model, 'fixture.light.new');
  assert.equal(calls, 3);
});

test('instance 404 and 410 are unsupported, while HTTP failures retry after a shorter cooldown', async () => {
  for (const [status, kind, ttl] of [
    [404, 'unsupported', SPEC_CACHE_TTLS.unsupported],
    [410, 'unsupported', SPEC_CACHE_TTLS.unsupported],
    [429, 'network', SPEC_CACHE_TTLS.transient],
    [500, 'network', SPEC_CACHE_TTLS.transient],
  ] as const) {
    let now = 0;
    let calls = 0;
    const client = new MijiaClient({
      now: () => now,
      fetch: fetcher(() => {
        calls++;
        return now >= ttl ? json(specification()) : json({}, status);
      }),
    });
    await assert.rejects(client.getSpec({ model, specType: type }), expectKind(kind, status));
    now = ttl - 1;
    await assert.rejects(client.getSpec({ model, specType: type }), expectKind(kind, status));
    assert.equal(calls, 1);
    now = ttl;
    await client.getSpec({ model, specType: type });
    assert.equal(calls, 2);
  }
});

test('transport timeouts and network errors use short failure caching and then recover', async () => {
  for (const firstError of [new TypeError('offline'), new ProtocolError('timeout', 'timeout')]) {
    let now = 0;
    let calls = 0;
    const client = new MijiaClient({
      now: () => now,
      fetch: fetcher(() => {
        calls++;
        if (calls === 1) throw firstError;
        return json(specification());
      }),
    });
    const kind = firstError instanceof ProtocolError ? firstError.kind : 'network';
    await assert.rejects(client.getSpec({ model, specType: type }), expectKind(kind));
    await assert.rejects(client.getSpec({ model, specType: type }), expectKind(kind));
    assert.equal(calls, 1);
    now = SPEC_CACHE_TTLS.transient;
    await client.getSpec({ model, specType: type });
    assert.equal(calls, 2);
  }
});

test('malformed remote specification IDs are response errors and cannot poison another type key', async () => {
  let now = 0;
  let calls = 0;
  const client = new MijiaClient({
    now: () => now,
    fetch: fetcher((url) => {
      calls++;
      const currentType = url.searchParams.get('type')!;
      const spec = specification(currentType);
      if (!now && currentType === type) spec.services[0].iid = 0;
      return json(spec);
    }),
  });
  await assert.rejects(client.getSpec({ model, specType: type }), expectKind('response'));
  await assert.rejects(client.getSpec({ model, specType: type }), expectKind('response'));
  await client.getSpec({ model, specType: nextType });
  assert.equal(calls, 2);
  now = SPEC_CACHE_TTLS.transient;
  await client.getSpec({ model, specType: type });
  assert.equal(calls, 3);
});

test('invalid caller identifiers fail before fetching or entering negative caches', async () => {
  let calls = 0;
  const client = new MijiaClient({
    fetch: fetcher(() => {
      calls++;
      return json(specification());
    }),
  });
  for (const input of [
    { model: '' },
    { model, specType: '' },
    { model, specType: 'not-a-urn' },
    { model, specType: null },
  ])
    await assert.rejects(
      client.getSpec(input as { model: string; specType?: string }),
      expectKind('validation'),
    );
  assert.equal(calls, 0);
  await client.getSpec({ model, specType: type });
  assert.equal(calls, 1);
});

test('successful specifications and failed specifications evict oldest entries at bounded sizes', async () => {
  let successCalls = 0;
  const success = new MijiaClient({
    fetch: fetcher(() => {
      successCalls++;
      return json(specification());
    }),
  });
  for (let i = 0; i <= 256; i++)
    await success.getSpec({ model: `fixture.light.${i}`, specType: type });
  await success.getSpec({ model: 'fixture.light.0', specType: type });
  assert.equal(successCalls, 258);

  let failureCalls = 0;
  const failure = new MijiaClient({
    fetch: fetcher(() => {
      failureCalls++;
      return json({}, 404);
    }),
  });
  for (let i = 0; i <= 512; i++)
    await assert.rejects(
      failure.getSpec({ model: `fixture.light.${i}`, specType: type }),
      expectKind('unsupported'),
    );
  await assert.rejects(
    failure.getSpec({ model: 'fixture.light.0', specType: type }),
    expectKind('unsupported'),
  );
  assert.equal(failureCalls, 514);
});

test('in-flight specification requests are bounded and capacity recovers when requests finish', async () => {
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const client = new MijiaClient({
    fetch: fetcher(async () => {
      calls++;
      await gate;
      return json(specification());
    }),
  });
  const pending = Array.from({ length: 128 }, (_, i) =>
    client.getSpec({ model: `fixture.light.${i}`, specType: type }),
  );
  await assert.rejects(
    client.getSpec({ model: 'fixture.light.overflow', specType: type }),
    expectKind('network'),
  );
  assert.equal(calls, 128);
  release();
  await Promise.all(pending);
  await client.getSpec({ model: 'fixture.light.overflow', specType: type });
  assert.equal(calls, 129);
});
