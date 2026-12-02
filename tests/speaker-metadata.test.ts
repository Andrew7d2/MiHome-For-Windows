import test from 'node:test';
import assert from 'node:assert/strict';
import { SpeakerCloud, speakerTrack } from '../electron/protocol/speaker';
import type { AuthSession } from '../electron/protocol';

type MetadataHandler = (path: string, payload: URLSearchParams) => Response | Promise<Response>;

test('fast playback reads skip metadata, preserve song identity and reuse later enrichment', async () => {
  const f = fixture(true);
  const fast = await f.cloud.state('speaker', false);
  assert.equal(fast.status, 1);
  assert.equal(fast.track?.id, 'song-1');
  assert.equal(f.metadataCalls().length, 0);
  const complete = await f.cloud.state('speaker');
  assert.ok(complete.track?.title);
  assert.equal(f.metadataCalls().length, 1);
  assert.equal((await f.cloud.state('speaker', false)).track?.title, complete.track?.title);
  assert.equal(f.metadataCalls().length, 1);
  f.setDetail({ audio_id: 'song-2' });
  const changed = await f.cloud.state('speaker', false);
  assert.equal(changed.track?.id, 'song-2');
  assert.equal(changed.track?.title, '');
  assert.equal(f.metadataCalls().length, 1);
});

test('artwork exposes bounded HTTPS cover fields, upgrades legacy HTTP and excludes audio links', () => {
  for (const key of ['cover', 'coverURL', 'coverUrl', 'albumCover'])
    assert.deepEqual(
      speakerTrack({
        title: '歌曲',
        [key]: 'https://artwork.example/cover.jpg',
        playUrl: 'https://audio.example/song.mp3',
      }),
      { title: '歌曲', artist: '', cover: 'https://artwork.example/cover.jpg' },
    );
  for (const cover of [
    'javascript:alert(1)',
    'data:image/png;base64,abc',
    'https://user:pass@artwork.example/cover.jpg',
    'https://artwork.example:444/cover.jpg',
    'https://artwork.example/' + 'x'.repeat(2048),
  ])
    assert.deepEqual(speakerTrack({ title: '歌曲', cover }), { title: '歌曲', artist: '' });
  assert.deepEqual(speakerTrack({ title: '歌曲', cover: 'http://y.gtimg.cn/music/cover.jpg' }), {
    title: '歌曲',
    artist: '',
    cover: 'https://y.gtimg.cn/music/cover.jpg',
  });
});

test('cover lookup fills complete player text and remains matched to the current audio ID across changes', async () => {
  const f = fixture(true, (_path, payload) => {
    const id = JSON.parse(payload.get('audioIdList')!)[0];
    return Response.json({
      code: 0,
      data: [
        { audioId: 'wrong', title: '错误封面', cover: 'https://artwork.example/wrong.jpg' },
        { audioId: id, cover: `https://artwork.example/${id}.jpg` },
      ],
    });
  });
  f.setDetail({ audio_id: 'song-1', title: '当前歌曲', artist: '当前歌手' });
  assert.deepEqual((await f.cloud.state('speaker')).track, {
    id: 'song-1',
    title: '当前歌曲',
    artist: '当前歌手',
    cover: 'https://artwork.example/song-1.jpg',
  });
  assert.equal(f.metadataCalls().length, 1);
  await f.cloud.state('speaker');
  assert.equal(f.metadataCalls().length, 1);
  f.setDetail({ audio_id: 'song-2', title: '另一首', artist: '另一位' });
  assert.equal((await f.cloud.state('speaker')).track?.cover, 'https://artwork.example/song-2.jpg');
  f.setStatus(0);
  assert.equal((await f.cloud.state('speaker')).track, undefined);
});

function fixture(protocol3: boolean, metadata?: MetadataHandler) {
  let session = {
    userId: 'speaker-owner',
    passToken: 'fixture-pass',
    deviceId: 'fixture-device',
    ua: 'fixture-agent',
  } as AuthSession;
  let status = 1;
  let detail: unknown = { audio_id: 'song-1' };
  let playerInfo: string | undefined;
  let allowLogin = true;
  const calls: { path: string; payload: URLSearchParams; owner: string }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === 'account.xiaomi.com')
      return Response.json(
        allowLogin
          ? { code: 0, userId: session.userId, location: 'https://api2.mina.mi.com/sts' }
          : { code: 403 },
      );
    if (url.pathname === '/sts')
      return new Response('{}', {
        headers: { 'set-cookie': 'serviceToken=fixture-mico; Domain=.mina.mi.com; Path=/; Secure' },
      });
    if (url.pathname === '/admin/v2/device_list')
      return Response.json({
        code: 0,
        data: [
          {
            miotDID: 'speaker',
            deviceID: 'speaker-service-id',
            capabilities: { ai_protocol_3_0: protocol3 ? 1 : 0 },
          },
        ],
      });
    const payload = new URLSearchParams(String(init?.body));
    calls.push({ path: url.pathname, payload, owner: session.userId });
    if (url.pathname === '/remote/ubus')
      return Response.json({
        code: 0,
        data: {
          code: 0,
          info:
            playerInfo ??
            JSON.stringify({
              status,
              volume: 17,
              play_song_detail: detail,
            }),
        },
      });
    assert.ok(['/aivs3/audio/info', '/music/song_info'].includes(url.pathname));
    return metadata
      ? metadata(url.pathname, payload)
      : Response.json({
          code: 0,
          data: [
            {
              audioId: 'song-1',
              title: '歌曲',
              artist: '歌手',
            },
          ],
        });
  };
  return {
    cloud: new SpeakerCloud(() => session, fetcher),
    calls,
    metadataCalls: () => calls.filter((c) => c.path !== '/remote/ubus'),
    setStatus: (value: number) => {
      status = value;
    },
    setDetail: (value: unknown) => {
      detail = value;
    },
    setPlayerInfo: (value: string) => {
      playerInfo = value;
    },
    forbidLogin: () => {
      allowLogin = false;
    },
    changeAccount: () => {
      session = { ...session, userId: 'other-owner' };
    },
  };
}

test('protocol 3 devices use audioIdList while older speakers use songIdList', async () => {
  for (const protocol3 of [true, false]) {
    const f = fixture(protocol3);
    assert.deepEqual(await f.cloud.state('speaker'), {
      status: 1,
      volume: 17,
      track: { id: 'song-1', title: '歌曲', artist: '歌手' },
    });
    assert.equal(f.metadataCalls().length, 1);
    const request = f.metadataCalls()[0];
    assert.equal(request.path, protocol3 ? '/aivs3/audio/info' : '/music/song_info');
    assert.deepEqual(JSON.parse(request.payload.get(protocol3 ? 'audioIdList' : 'songIdList')!), [
      'song-1',
    ]);
  }
});

test('complete player metadata checks optional lyric metadata and a stopped player clears any old song', async () => {
  const f = fixture(true);
  f.setDetail({
    audio_id: 'song-1',
    title: '当前歌曲',
    artist: '当前歌手',
    cover: 'https://artwork.example/current.jpg',
    url: 'https://private.invalid/token',
  });
  assert.deepEqual((await f.cloud.state('speaker')).track, {
    id: 'song-1',
    title: '当前歌曲',
    artist: '当前歌手',
    cover: 'https://artwork.example/current.jpg',
  });
  assert.equal(f.metadataCalls().length, 1);
  f.setStatus(0);
  assert.deepEqual(await f.cloud.state('speaker'), { status: 0, volume: 17 });
  assert.equal(f.metadataCalls().length, 1);
});

test('metadata picks the matching audio ID instead of an unrelated result', async () => {
  const f = fixture(true, () =>
    Response.json({
      code: 0,
      data: [
        { audioId: 'unrelated', title: '错误歌曲', artist: '错误歌手' },
        { audioId: 'song-1', title: '正确歌曲', artist: '正确歌手' },
      ],
    }),
  );
  assert.deepEqual((await f.cloud.state('speaker')).track, {
    id: 'song-1',
    title: '正确歌曲',
    artist: '正确歌手',
  });
  const missingId = fixture(true, () =>
    Response.json({ code: 0, data: [{ title: '没有 ID 的歌曲', artist: '不能确认为当前歌手' }] }),
  );
  assert.equal((await missingId.cloud.state('speaker')).track, undefined);
});

test('unquoted 64-bit metadata IDs match their exact player ID without numeric rounding', async () => {
  for (const idField of ['audioId', 'songID', 'audioID']) {
    const f = fixture(
      idField === 'audioId',
      () =>
        new Response(
          `{"code":0,"data":[{"${idField}":9007199254740993123,"name":"完整编号歌曲","artistName":"完整编号歌手"}]}`,
          { headers: { 'Content-Type': 'application/json' } },
        ),
    );
    f.setDetail({ audio_id: '9007199254740993123' });
    assert.deepEqual((await f.cloud.state('speaker')).track, {
      id: '9007199254740993123',
      title: '完整编号歌曲',
      artist: '完整编号歌手',
    });
  }
});

test('nested player info retains an unquoted 64-bit audio ID for metadata lookup', async () => {
  const f = fixture(true, (_path, payload) => {
    assert.deepEqual(JSON.parse(payload.get('audioIdList')!), ['9007199254740993123']);
    return Response.json({
      code: 0,
      data: [{ audioId: '9007199254740993123', title: '歌曲', artist: '歌手' }],
    });
  });
  f.setPlayerInfo('{"status":1,"volume":17,"play_song_detail":{"audio_id":9007199254740993123}}');
  assert.deepEqual((await f.cloud.state('speaker')).track, {
    id: '9007199254740993123',
    title: '歌曲',
    artist: '歌手',
  });
});

test('partial player title still tries the fallback for artist and caches the completed display metadata', async () => {
  const f = fixture(true, (path) =>
    Response.json({
      code: 0,
      data:
        path === '/aivs3/audio/info' ? [] : [{ songID: 'song-1', artist: { name: '补查的歌手' } }],
    }),
  );
  f.setDetail({ audio_id: 'song-1', title: '当前歌名' });
  assert.deepEqual((await f.cloud.state('speaker')).track, {
    id: 'song-1',
    title: '当前歌名',
    artist: '补查的歌手',
  });
  assert.deepEqual(
    f.metadataCalls().map((c) => c.path),
    ['/aivs3/audio/info', '/music/song_info'],
  );
  f.setDetail({ audio_id: 'song-1' });
  assert.deepEqual((await f.cloud.state('speaker')).track, {
    id: 'song-1',
    title: '当前歌名',
    artist: '补查的歌手',
  });
  assert.equal(f.metadataCalls().length, 2);
});

test('failed lookup beside a partial player title retries after thirty seconds to fill its missing artist', async (t) => {
  let now = 1_800_000_000_000;
  let available = false;
  t.mock.method(Date, 'now', () => now);
  const f = fixture(true, () =>
    Response.json({
      code: 0,
      data: available ? [{ audioId: 'song-1', title: '云端歌名', artist: '恢复后的歌手' }] : [],
    }),
  );
  f.setDetail({ audio_id: 'song-1', title: '当前歌名' });
  assert.deepEqual((await f.cloud.state('speaker')).track, {
    id: 'song-1',
    title: '当前歌名',
    artist: '',
  });
  assert.equal(f.metadataCalls().length, 2);
  now += 29_999;
  await f.cloud.state('speaker');
  assert.equal(f.metadataCalls().length, 2);
  now++;
  available = true;
  assert.deepEqual((await f.cloud.state('speaker')).track, {
    id: 'song-1',
    title: '当前歌名',
    artist: '恢复后的歌手',
  });
  assert.equal(f.metadataCalls().length, 3);
});

test('metadata outages and malformed responses keep the confirmed playback status usable', async () => {
  for (const response of [
    () => Response.json({ code: 500 }, { status: 500 }),
    () => new Response('invalid-json'),
    () => Response.json({ code: 0, data: {} }),
    () => Promise.reject(new Error('connection failed')),
  ]) {
    const f = fixture(true, response);
    assert.deepEqual(await f.cloud.state('speaker'), { status: 1, volume: 17 });
    assert.equal(f.metadataCalls().length, 2);
  }
});

test('optional metadata losing authorization does not discard a successful player status', async () => {
  const f = fixture(true, () => {
    f.forbidLogin();
    return Response.json({ code: 401 }, { status: 401 });
  });
  assert.deepEqual(await f.cloud.state('speaker'), { status: 1, volume: 17 });
});

test('account changes during metadata lookup cannot return another account song', async () => {
  const f = fixture(true, () => {
    f.changeAccount();
    return Response.json({
      code: 0,
      data: [{ audioId: 'song-1', title: '旧账号的歌曲', artist: '歌手' }],
    });
  });
  await assert.rejects(f.cloud.state('speaker'), /账号已变化/);
});

test('track text is bounded and sanitized and excludes URLs, tokens and raw metadata', () => {
  assert.deepEqual(
    speakerTrack({
      title: '  歌曲\n名称\u0000 ',
      artist_name: ' 歌手\r名字 ',
      play_url: 'https://private.invalid/?token=secret',
      token: 'secret',
      album: { artist: 'raw record' },
    }),
    { title: '歌曲 名称', artist: '歌手 名字' },
  );
  const long = speakerTrack({ title: '歌'.repeat(501), artist: '手'.repeat(501) })!;
  assert.equal(long.title.length, 500);
  assert.equal(long.artist.length, 500);
  assert.deepEqual(
    speakerTrack({ title: 123, artist: { name: 123 }, url: 'https://private.invalid' }),
    undefined,
  );
  assert.deepEqual(speakerTrack({ name: '旧版歌曲', artist: { artistID: 12, name: '旧版歌手' } }), {
    title: '旧版歌曲',
    artist: '旧版歌手',
  });
});

test('positive metadata cache expires after thirty minutes and is isolated by account', async (t) => {
  let now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  const f = fixture(true);
  await f.cloud.state('speaker');
  now += 30 * 60_000 - 1;
  await f.cloud.state('speaker');
  assert.equal(f.metadataCalls().length, 1);
  now++;
  await f.cloud.state('speaker');
  assert.equal(f.metadataCalls().length, 2);
  f.changeAccount();
  await f.cloud.state('speaker');
  assert.equal(f.metadataCalls().length, 3);
  assert.equal(f.metadataCalls().at(-1)?.owner, 'other-owner');
});

test('missing metadata retries after thirty seconds rather than on every state refresh', async (t) => {
  let now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  const f = fixture(true, () => Response.json({ code: 0, data: [] }));
  await f.cloud.state('speaker');
  assert.equal(f.metadataCalls().length, 2);
  now += 29_999;
  await f.cloud.state('speaker');
  assert.equal(f.metadataCalls().length, 2);
  now++;
  await f.cloud.state('speaker');
  assert.equal(f.metadataCalls().length, 4);
});

test('metadata cache retains at most one hundred audio IDs', async (t) => {
  t.mock.method(Date, 'now', () => 1_800_000_000_000);
  const f = fixture(true, (_path, payload) => {
    const id = JSON.parse(payload.get('audioIdList')!)[0];
    return Response.json({ code: 0, data: [{ audioId: id, title: `歌曲 ${id}`, artist: '歌手' }] });
  });
  for (let index = 0; index < 101; index++) {
    f.setDetail({ audio_id: `song-${index}` });
    await f.cloud.state('speaker');
  }
  assert.equal(f.metadataCalls().length, 101);
  f.setDetail({ audio_id: 'song-100' });
  await f.cloud.state('speaker');
  assert.equal(f.metadataCalls().length, 101);
  f.setDetail({ audio_id: 'song-0' });
  await f.cloud.state('speaker');
  assert.equal(f.metadataCalls().length, 102);
});
