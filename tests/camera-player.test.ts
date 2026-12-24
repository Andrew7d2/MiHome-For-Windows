import test from 'node:test';
import { UserVisibleError } from '../shared/errors';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { CameraPlayer, CAMERA_RUNTIME_SHA256, cameraSessionId } from '../electron/camera-player';

test('completed or cancelled starts never retain identifiers from closed windows', async () => {
  let allowRead!: (value: string) => void;
  let started!: () => void;
  const reading = new Promise<void>((resolve) => {
    started = resolve;
  });
  const player = new CameraPlayer(
    '',
    (did) => {
      if (did !== 'blocked') return Promise.reject(new UserVisibleError('请求失败。'));
      started();
      return new Promise((resolve) => {
        allowRead = resolve;
      });
    },
    () => 'scope',
    () => true,
  );
  const pending = player.start(10, 'blocked', 'sd');
  const cancelled = assert.rejects(pending, /观看已取消/);
  await reading;
  await player.stopOwner(10);
  allowRead('rtsp://127.0.0.1/fixture');
  await cancelled;
  for (let owner = 1; owner <= 40; owner++)
    await assert.rejects(player.start(owner, 'offline', 'sd'), /请求失败/);
  assert.equal((player as unknown as { pending: Map<string, symbol> }).pending.size, 0);
  player.shutdown();
  await assert.rejects(player.start(10, 'offline', 'sd'), /观看已取消/);
});

const runtime = fileURLToPath(new URL('../vendor/go2rtc/go2rtc.exe', import.meta.url));

const localFixture = 'rtsp://127.0.0.1:1/mihome-no-video-fixture';

test('camera media URLs require the exact local host, UUID version and bounded route', () => {
  const id = randomUUID();
  const url = `mihome-camera://stream/${id}/video.mp4`;
  assert.equal(cameraSessionId(url), id);
  for (const invalid of [
    '',
    'not a URL',
    url.replace('mihome-camera:', 'https:'),
    url.replace('//stream/', '//other/'),
    url.replace('//stream/', '//user:pass@stream/'),
    url.replace('//stream/', '//stream:123/'),
    url + '?source=private',
    url + '#private',
    url + '/extra',
    url.replace('/video.mp4', '/video.m3u8'),
    url.replace(id, 'arbitrary-session'),
    url.replace(id, id.slice(0, 14) + '1' + id.slice(15)),
  ])
    assert.equal(cameraSessionId(invalid), null, invalid);
});

test('the bundled runtime matches the pinned v1.10.0 security build', async () => {
  const expected = 'adc250d5d3ac995cc6ee1e9c8216ca40486831e97e37c2b706dcc563d781ba0a';
  assert.equal(CAMERA_RUNTIME_SHA256, expected);
  const executable = await readFile(runtime);
  assert.equal(executable.subarray(0, 2).toString(), 'MZ');
  assert.equal(executable.length, 21203968);
  assert.equal(createHash('sha256').update(executable).digest('hex'), expected);
});

function deferredSource() {
  let resolve!: (source: string) => void;
  let entered!: () => void;
  const ready = new Promise<void>((done) => {
    entered = done;
  });
  const pending = new Promise<string>((done) => {
    resolve = done;
  });
  return {
    ready,
    resolve: () => resolve(localFixture),
    source: () => {
      entered();
      return pending;
    },
  };
}

test(
  'an aborted media request does not stop its camera session',
  { skip: process.platform !== 'win32', timeout: 15000 },
  async () => {
    const player = new CameraPlayer(
      runtime,
      async () => localFixture,
      () => 'home',
      () => true,
    );
    try {
      const session = await player.start(1, 'fixture', 'full');
      const controller = new AbortController();
      controller.abort();
      await player.response(new Request(session.url, { signal: controller.signal }));
      await assert.rejects(player.move(1, session.id, 'left'), /暂不支持云台/);
    } finally {
      player.shutdown();
    }
  },
);

test('pending credentials are discarded after owner cancellation, hiding, scope change or shutdown', async () => {
  for (const reason of ['owner', 'all', 'hidden', 'scope', 'shutdown'] as const) {
    let scope = 'live:owner:home-1';
    let visible = true;
    const fixture = deferredSource();

    const player = new CameraPlayer(
      'must-not-be-opened.exe',
      fixture.source,
      () => scope,
      () => visible,
    );
    try {
      const pending = player.start(1, 'fixture', 'sd');
      const rejected = assert.rejects(pending, /观看已取消/);
      await fixture.ready;
      if (reason === 'owner') await player.stopOwner(1);
      if (reason === 'all') await player.stopAll();
      if (reason === 'hidden') visible = false;
      if (reason === 'scope') scope = 'live:owner:home-2';
      if (reason === 'shutdown') player.shutdown();
      fixture.resolve();
      await rejected;
    } finally {
      player.shutdown();
    }
  }
});

test('overlapping starts of the same camera cancel the older attempt and reject an untrusted runtime', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mihome-camera-untrusted-test-'));
  const executable = path.join(directory, 'not-the-runtime.exe');
  await writeFile(executable, 'MZ fixture, not a trusted executable');
  const player = new CameraPlayer(
    executable,
    async () => localFixture,
    () => 'home',
    () => true,
  );
  try {
    const first = player.start(1, 'same-camera', 'sd');
    const second = player.start(1, 'same-camera', 'hd');
    const results = await Promise.allSettled([first, second]);
    assert.equal(results[0].status, 'rejected');
    assert.equal(results[1].status, 'rejected');
    if (results[0].status === 'rejected') assert.match(String(results[0].reason), /观看已取消/);
    if (results[1].status === 'rejected') assert.match(String(results[1].reason), /视频组件不完整/);
  } finally {
    player.shutdown();
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test('separate camera cards keep independent pending starts and cancel by device', async () => {
  const a = deferredSource(),
    b = deferredSource();
  const player = new CameraPlayer(
    'missing.exe',
    (did) => (did === 'a' ? a.source() : b.source()),
    () => 'home',
    () => true,
  );
  try {
    const first = player.start(1, 'a', 'hd');
    const firstResult = assert.rejects(first, /观看已取消/);
    await a.ready;
    const second = player.start(1, 'b', 'full');
    const secondResult = assert.rejects(second, /视频连接|视频组件/);
    await b.ready;
    await player.cancel(1, 'a');
    a.resolve();
    b.resolve();
    await Promise.all([firstResult, secondResult]);
  } finally {
    player.shutdown();
  }
});

test('same-device lens starts are independent and canceling one lens preserves the other', async () => {
  const primary = deferredSource(),
    secondary = deferredSource();
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mihome-lens-test-'));
  const executable = path.join(directory, 'untrusted.exe');
  await writeFile(executable, 'untrusted runtime');
  const player = new CameraPlayer(
    executable,
    (_did, _quality, lens) => (lens === 'secondary' ? secondary.source() : primary.source()),
    () => 'home',
    () => true,
  );
  try {
    const first = player.start(1, 'dual', 'full', 'primary');
    const firstResult = assert.rejects(first, /观看已取消/);
    await primary.ready;
    const second = player.start(1, 'dual', 'full', 'secondary');
    const secondResult = assert.rejects(second, /视频组件不完整/);
    await secondary.ready;
    await player.cancel(1, 'dual', 'primary');
    primary.resolve();
    secondary.resolve();
    await Promise.all([firstResult, secondResult]);
  } finally {
    player.shutdown();
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test('cancel without a lens invalidates both pending lenses and validates lens input', async () => {
  const primary = deferredSource(),
    secondary = deferredSource();
  const player = new CameraPlayer(
    'must-not-open.exe',
    (_did, _quality, lens) => (lens === 'secondary' ? secondary.source() : primary.source()),
    () => 'home',
    () => true,
  );
  try {
    const first = player.start(1, 'dual', 'full', 'primary');
    const firstResult = assert.rejects(first, /观看已取消/);
    await primary.ready;
    const second = player.start(1, 'dual', 'full', 'secondary');
    const secondResult = assert.rejects(second, /观看已取消/);
    await secondary.ready;
    await assert.rejects(player.cancel(1, 'dual', 'invalid' as never), /请求无效/);
    await player.cancel(1, 'dual');
    primary.resolve();
    secondary.resolve();
    await Promise.all([firstResult, secondResult]);
  } finally {
    player.shutdown();
  }
});

test(
  'native dual-lens relays coexist, stop independently and enforce the four-stream limit',
  { skip: process.platform !== 'win32', timeout: 30000 },
  async () => {
    const player = new CameraPlayer(
      runtime,
      async () => localFixture,
      () => 'home',
      () => true,
    );
    try {
      const [primary, secondary] = await Promise.all([
        player.start(1, 'dual', 'full', 'primary'),
        player.start(1, 'dual', 'full', 'secondary'),
      ]);
      assert.notEqual(primary.id, secondary.id);
      await player.cancel(1, 'dual', 'primary');
      assert.equal((await player.response(new Request(primary.url))).status, 403);
      await assert.rejects(player.move(1, secondary.id, 'left'), /暂不支持云台/);
      await player.start(1, 'dual', 'full', 'primary');
      await player.start(1, 'another', 'full', 'primary');
      await player.start(1, 'another', 'full', 'secondary');
      await assert.rejects(player.start(1, 'fifth', 'full'), /最多同时观看四个画面/);
      await player.cancel(1, 'dual');
      assert.equal((await player.response(new Request(secondary.url))).status, 403);
      await player.stopAll();
      assert.deepEqual(await relayChildren(), []);
    } finally {
      player.shutdown();
    }
  },
);

test('invalid or unknown media requests are forbidden without starting or resolving a source', async () => {
  let requests = 0;
  const player = new CameraPlayer(
    runtime,
    async () => {
      requests++;
      return localFixture;
    },
    () => 'home',
    () => true,
  );
  try {
    const url = `mihome-camera://stream/${randomUUID()}/video.mp4`;
    assert.equal((await player.response(new Request(url))).status, 403);
    assert.equal((await player.response(new Request(url, { method: 'POST' }))).status, 403);
    assert.equal(
      (await player.response(new Request('https://stream.invalid/video.mp4'))).status,
      403,
    );
    await player.stop(randomUUID(), 1);
    assert.equal(requests, 0);
  } finally {
    player.shutdown();
  }
});

test(
  'return to a saved camera position is owner scoped, single flight and canceled with its session',
  { skip: process.platform !== 'win32', timeout: 10000 },
  async () => {
    let scope = 'home';
    let entered!: () => void, finish!: () => void;
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let requests = 0,
      targetHome = '',
      signal: AbortSignal | undefined;
    const player = new CameraPlayer(
      runtime,
      async () => localFixture,
      () => scope,
      () => true,
      undefined,
      async (did, homeId, cancellation) => {
        requests++;
        assert.equal(did, 'fixture');
        targetHome = homeId!;
        signal = cancellation;
        entered();
        await pending;
        cancellation.throwIfAborted();
      },
    );
    try {
      const session = await player.start(1, 'fixture', 'full', 'primary', 'verified-home');
      assert.equal(session.homePosition, true);
      await assert.rejects(player.move(2, session.id, 'home'), /请先打开/);
      assert.equal(requests, 0);
      const returning = player.move(1, session.id, 'home');
      const rejected = assert.rejects(returning, /取消|abort/i);
      await ready;
      assert.equal(targetHome, 'verified-home');
      await assert.rejects(player.move(1, session.id, 'home'), /正在恢复/);
      await assert.rejects(player.move(1, session.id, 'left'), /正在恢复/);
      assert.equal(requests, 1);
      scope = 'different-home';
      await assert.rejects(player.move(1, session.id, 'home'), /请先打开/);
      await player.stop(session.id, 1);
      assert.equal(signal?.aborted, true);
      finish();
      await rejected;
      assert.equal(requests, 1);
    } finally {
      finish?.();
      player.shutdown();
    }
  },
);

test(
  'local decoder starts during camera network setup and cancellation reaps it',
  { skip: process.platform !== 'win32' },
  async () => {
    const network = deferredSource();
    const player = new CameraPlayer(
      runtime,
      async () => 'xiaomi://192.168.1.1?local=1&vendor=cs2',
      () => 'home',
      () => true,
      async () => {
        await network.source();
      },
    );
    const started = player.start(1, 'fixture', 'full');
    const rejected = assert.rejects(started, /取消/);
    try {
      await network.ready;
      let children: number[] = [];
      for (let i = 0; i < 3 && !children.length; i++) children = await relayChildren();
      assert.equal(children.length, 1);
    } finally {
      await player.stopOwner(1);
      network.resolve();
      await rejected;
      player.shutdown();
    }
    assert.deepEqual(await relayChildren(), []);
  },
);

test('a player without a saved-position provider refuses home without starting a source', async () => {
  const player = new CameraPlayer(
    'unused',
    async () => {
      throw Error('must not read source');
    },
    () => 'home',
    () => true,
  );
  try {
    await assert.rejects(player.move(1, randomUUID(), 'home'), /请先打开/);
  } finally {
    player.shutdown();
  }
});

const execute = promisify(execFile);
async function relayChildren(): Promise<number[]> {
  const command = `@(Get-CimInstance Win32_Process -Filter "ParentProcessId = ${process.pid} AND Name = 'go2rtc.exe'" | Select-Object -ExpandProperty ProcessId) | ConvertTo-Json -Compress`;
  const { stdout } = await execute(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', command],
    { windowsHide: true, timeout: 10000 },
  );
  const value: number | number[] | null = stdout.trim() ? JSON.parse(stdout) : null;
  return value === null ? [] : Array.isArray(value) ? value : [value];
}
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
async function exited(pid: number) {
  for (let attempt = 0; attempt < 60 && alive(pid); attempt++) await delay(50);
  assert.equal(alive(pid), false, 'The private relay must actually exit');
}

test(
  'native relay owner isolation and shutdown leave no child even during the stop grace period',
  { skip: process.platform !== 'win32', timeout: 30000 },
  async () => {
    const player = new CameraPlayer(
      runtime,
      async () => localFixture,
      () => 'home',
      () => true,
    );
    const children = new Set<number>();
    try {
      const first = await player.start(11, 'fixture-first', 'sd');
      assert.equal(first.homePosition, false);
      await assert.rejects(player.move(11, first.id, 'home'), /不支持返回米家保存/);
      const firstProcesses = await relayChildren();
      assert.equal(firstProcesses.length, 1);
      const firstPid = firstProcesses[0];
      children.add(firstPid);
      assert.equal(cameraSessionId(first.url), first.id);
      assert.equal(/rtsp|127\.0\.0\.1|password|client_private|source=/.test(first.url), false);

      const second = await player.start(22, 'fixture-second', 'hd');
      const bothProcesses = await relayChildren();
      bothProcesses.forEach((pid) => children.add(pid));
      assert.equal(bothProcesses.length, 2);
      const secondPid = bothProcesses.find((pid) => pid !== firstPid)!;

      await player.stop(first.id, 22);
      assert.equal(alive(firstPid), true, 'Another owner cannot stop this relay');
      assert.equal(alive(secondPid), true);

      await player.stopOwner(22);
      await exited(secondPid);
      assert.equal(alive(firstPid), true, 'Stopping one owner preserves the other relay');
      assert.equal((await player.response(new Request(second.url))).status, 403);

      const stopping = player.stop(first.id, 11);

      player.shutdown();
      await exited(firstPid);
      await stopping;
      assert.equal((await player.response(new Request(first.url))).status, 403);
      assert.deepEqual(await relayChildren(), []);
    } finally {
      player.shutdown();
      await Promise.all([...children].map(exited));
    }
  },
);
