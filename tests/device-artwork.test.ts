import test from 'node:test';
import assert from 'node:assert/strict';
import { ProductArtwork, ARTWORK_CACHE_TTLS } from '../electron/protocol/device-artwork';
import { MijiaClient } from '../electron/protocol/client';
import { ProtocolError, type AuthSession } from '../electron/protocol/types';

const model = 'fixture.light.one';
const image = 'https://cdn.cnbj1.fds.api.mi-img.com/product/light.png?width=120';
function product(currentModel = model, realIcon: unknown = image) {
  return { code: 0, data: { model: currentModel, realIcon, privateMetadata: 'never-returned' } };
}
function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status });
}
function fetcher(
  handler: (url: URL, init: RequestInit) => Response | Promise<Response>,
): typeof fetch {
  return (async (url: Parameters<typeof fetch>[0], init?: RequestInit) =>
    handler(new URL(String(url)), init ?? {})) as typeof fetch;
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

test('public product artwork uses only the model query and returns URLs without credentials or metadata', async () => {
  const session: AuthSession = {
    userId: 'fixture-account',
    cUserId: 'fixture-cuid',
    ssecurity: 'AAECAwQFBgcICQoLDA0ODw==',
    serviceToken: 'fixture-token',
    deviceId: 'fixture-device',
    pass_o: 'fixture-pass',
    ua: 'fixture-agent',
    expireTime: 9_999_999_999_999,
    saveTime: 0,
  };
  let calls = 0;
  const client = new MijiaClient({
    fetch: fetcher((url, init) => {
      calls++;
      assert.equal(url.origin, 'https://home.mi.com');
      assert.equal(url.pathname, '/cgi-op/api/v1/baike/v2/product');
      assert.deepEqual([...url.searchParams], [['model', model]]);
      const headers = new Headers(init.headers);
      assert.equal(headers.has('cookie'), false);
      assert.equal(headers.has('authorization'), false);
      assert.equal(headers.has('referer'), false);
      assert.equal(headers.has('user-agent'), false);
      assert.equal(init.body, undefined);
      assert.equal(init.method, 'GET');
      assert.equal(init.credentials, 'omit');
      assert.equal(init.referrerPolicy, 'no-referrer');
      assert.equal(init.redirect, 'manual');
      return json(product());
    }),
  });
  client.setSession(session);
  assert.deepEqual(await client.getDeviceArtwork([model]), { [model]: image });
  client.setSession(undefined);
  assert.deepEqual(await client.getDeviceArtwork([model]), { [model]: image });
  assert.equal(calls, 1);
});

test('successful artwork remains cached for seven days and callers cannot modify the cached result', async () => {
  let calls = 0;
  let now = 0;
  const artwork = new ProductArtwork(
    fetcher(() => {
      calls++;
      return json(product());
    }),
    () => now,
  );
  const first = await artwork.get([model]);
  first[model] = 'changed outside';
  now = ARTWORK_CACHE_TTLS.success - 1;
  assert.deepEqual(await artwork.get([model]), { [model]: image });
  assert.equal(calls, 1);
  now++;
  await artwork.get([model]);
  assert.equal(calls, 2);
});

test('overlapping batches coalesce the same model and share a global limit of three public requests', async () => {
  const gate = deferred();
  let calls = 0;
  let active = 0;
  let maximum = 0;
  const artwork = new ProductArtwork(
    fetcher(async (url) => {
      calls++;
      active++;
      maximum = Math.max(maximum, active);
      await gate.promise;
      active--;
      return json(product(url.searchParams.get('model')!));
    }),
  );
  const one = artwork.get([
    model,
    'fixture.light.two',
    'fixture.light.three',
    'fixture.light.four',
  ]);
  const two = artwork.get([model, model, 'fixture.light.five']);
  await Promise.resolve();
  assert.equal(calls, 3);
  gate.resolve();
  const [a, b] = await Promise.all([one, two]);
  assert.equal(Object.keys(a).length, 4);
  assert.equal(Object.keys(b).length, 2);
  assert.equal(calls, 5);
  assert.equal(maximum, 3);
});

test('confirmed missing artwork cools down for six hours before looking for newly added images', async () => {
  for (const response of [
    () => json({ code: 0, data: null }),
    () => json(product(model, '')),
    () => json(product(model, null)),
    () => json({}, 404),
    () => json({}, 410),
  ]) {
    let calls = 0;
    let now = 0;
    const artwork = new ProductArtwork(
      fetcher(() => {
        calls++;
        return calls === 1 ? response() : json(product());
      }),
      () => now,
    );
    assert.deepEqual(await artwork.get([model]), {});
    now = ARTWORK_CACHE_TTLS.missing - 1;
    assert.deepEqual(await artwork.get([model]), {});
    assert.equal(calls, 1);
    now++;
    assert.deepEqual(await artwork.get([model]), { [model]: image });
    assert.equal(calls, 2);
  }
});

test('network, timeout, HTTP and malformed responses remain optional and retry after thirty seconds', async () => {
  for (const badResponse of [
    () => {
      throw new Error('https://internal.example/?secret=not-exposed');
    },
    () => {
      throw new ProtocolError('timeout', 'timeout');
    },
    () => json({}, 503),
    () => new Response('not-json'),
    () => json({ code: 1, message: 'private-metadata' }),
    () => json({ code: 0, data: {} }),
    () => json(product('another.model.name')),
  ]) {
    let calls = 0;
    let now = 0;
    const artwork = new ProductArtwork(
      fetcher(() => {
        calls++;
        return calls === 1 ? badResponse() : json(product());
      }),
      () => now,
    );
    assert.deepEqual(await artwork.get([model]), {});
    assert.deepEqual(await artwork.get([model]), {});
    assert.equal(calls, 1);
    now = ARTWORK_CACHE_TTLS.transient;
    assert.deepEqual(await artwork.get([model]), { [model]: image });
    assert.equal(calls, 2);
  }
});

test('wrong product models and unsafe image URLs never become renderer artwork', async () => {
  for (const url of [
    'https://untrusted.example/image.png',
    'https://user:password@mi.com/p.png',
    'file:///private.png',
    'javascript:alert(1)',
    'https://mi.com:8443/p.png',
    'https://mi.com.evil.example/p.png',
  ]) {
    const artwork = new ProductArtwork(fetcher(() => json(product(model, url))));
    assert.deepEqual(await artwork.get([model]), {});
  }
  const mismatched = new ProductArtwork(fetcher(() => json(product('fixture.other.model', image))));
  assert.deepEqual(await mismatched.get([model]), {});
  const upgrade = new ProductArtwork(
    fetcher(() => json(product(model, image.replace('https:', 'http:') + '#fragment'))),
  );
  assert.deepEqual(await upgrade.get([model]), { [model]: image });
});

test('invalid models and oversized batches are rejected before public network access', async () => {
  let calls = 0;
  const artwork = new ProductArtwork(
    fetcher(() => {
      calls++;
      return json(product());
    }),
  );
  for (const models of [
    [''],
    ['no-dots'],
    ['fixture.model?secret=x'],
    ['fixture/model.one'],
    ['fixture. model'],
    ['a'.repeat(161) + '.model'],
    Array(257).fill(model),
    null,
  ])
    await assert.rejects(
      artwork.get(models as string[]),
      (error: unknown) => error instanceof ProtocolError && error.kind === 'validation',
    );
  assert.deepEqual(await artwork.get([]), {});
  assert.equal(calls, 0);
});

test('artwork cache evicts old models after 256 entries', async () => {
  let calls = 0;
  const artwork = new ProductArtwork(
    fetcher((url) => {
      calls++;
      return json(product(url.searchParams.get('model')!));
    }),
  );
  await artwork.get(Array.from({ length: 256 }, (_, index) => `fixture.light.${index}`));
  await artwork.get(['fixture.light.next']);
  await artwork.get(['fixture.light.0']);
  assert.equal(calls, 258);
});

test('queued artwork work remains bounded across disjoint overlapping batches', async () => {
  const gate = deferred();
  let calls = 0;
  const artwork = new ProductArtwork(
    fetcher(async (url) => {
      calls++;
      await gate.promise;
      return json(product(url.searchParams.get('model')!));
    }),
  );
  const a = artwork.get(Array.from({ length: 150 }, (_, index) => `fixture.light.${index}`));
  const b = artwork.get(Array.from({ length: 150 }, (_, index) => `fixture.light.${index + 150}`));
  gate.resolve();
  const result = await Promise.all([a, b]);
  assert.equal(Object.keys(result[0]).length + Object.keys(result[1]).length, 256);
  assert.equal(calls, 256);
  assert.deepEqual(await artwork.get(['fixture.light.299']), { 'fixture.light.299': image });
  assert.equal(calls, 257);
});
