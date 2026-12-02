import assert from 'node:assert/strict';
import test from 'node:test';
import { SpeakerCloud } from '../electron/protocol/speaker';
import { speakerModeCode, validateSpeakerSelection } from '../shared/speaker-music';
import type { AuthSession } from '../electron/protocol';
function fixture(count = 51) {
  let session = {
    userId: 'user',
    passToken: 'private-pass',
    deviceId: 'app',
    ua: 'test',
  } as AuthSession;
  const writes: { method: string; message: Record<string, unknown> }[] = [];
  const requests: string[] = [];
  let queue = ['audio-0', 'audio-1'],
    loop = 3,
    failWrite = false,
    confirm = true,
    failLists = false,
    source = false,
    current = 'audio-0',
    position = 20000,
    status = 1,
    available = true,
    failStatus = false,
    failSongs = false,
    failReceipt = false;
  const listId = '9007199254740993123';
  const songs = Array.from({ length: count }, (_, i) => ({
    songID: `legacy-${i}`,
    audioID: `audio-${i}`,
    name: `歌曲 ${i}`,
    artist: { name: '示例歌手' },
    playUrl: 'https://private/audio.mp3',
    duration: 240,
    authentication: true,
    origin: 'xiaowei',
    originSongID: `cp-${i}`,
    albumID: 12,
    unplayableCode: 0,
  }));
  const info = (value: unknown) =>
    new Response(JSON.stringify({ code: 0, data: { code: 0, info: JSON.stringify(value) } }));
  const cloud = new SpeakerCloud(
    () => session,
    async (input, init) => {
      const url = new URL(String(input));
      requests.push(url.pathname);
      if (url.hostname === 'account.xiaomi.com')
        return new Response(
          JSON.stringify({ code: 0, userId: 'user', location: 'https://api2.mina.mi.com/sts' }),
        );
      if (url.pathname === '/sts')
        return new Response('{}', {
          headers: { 'set-cookie': 'serviceToken=private-service; Path=/' },
        });
      assert.ok(!new Headers(init?.headers).get('Cookie')?.includes('private-pass'));
      if (url.pathname === '/admin/v2/device_list')
        return new Response(
          JSON.stringify({
            code: 0,
            data: [
              { miotDID: 'speaker', deviceID: 'mina-id', capabilities: { ai_protocol_3_0: 1 } },
            ],
          }),
        );
      if (url.pathname === '/music/playlist/v2/lists')
        return failLists
          ? new Response('{"code":500}')
          : new Response(
              `{"code":0,"data":[{"id":${listId},"name":"我的收藏","songCount":${count}}]}`,
            );
      if (url.pathname === '/music/playlist/v2/songs') {
        if (failSongs) return new Response('{"code":0,');
        assert.equal(init?.method, 'GET');
        assert.equal(url.searchParams.get('listId'), listId);
        const offset = Number(url.searchParams.get('offset'));
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              songCount: count,
              nextStartOffset: offset + 50 < count ? offset + 50 : -1,
              songList: songs
                .slice(offset, offset + 50)
                .map((r) => ({ ...r, ...(!available ? { playUrl: '' } : {}) })),
            },
          }),
        );
      }
      if (url.pathname === '/aivs3/audio/info')
        return new Response(
          JSON.stringify({
            code: 0,
            data: queue.map((id) => ({
              audioId: id,
              title: `歌曲 ${id}`,
              artist: '示例歌手',
              url: 'https://private/audio.mp3',
              token: 'secret',
            })),
          }),
        );
      if (url.pathname === '/remote/ubus') {
        const params = new URLSearchParams(String(init?.body)),
          method = params.get('method')!,
          message = JSON.parse(params.get('message')!);
        if (method === 'player_get_play_status')
          return failStatus
            ? new Response('{"code":0,')
            : info({
                status,
                loop_type: loop,
                play_song_detail: { audio_id: current, position, duration: 240000 },
                track_list: queue,
              });
        if (method === 'player_get_context')
          return new Response(
            `{"code":0,"data":{"code":0,"info":${JSON.stringify(`{"audio_meta":{${source ? `"favorites_id":${listId}` : ''}}}`)}}}`,
          );
        writes.push({ method, message });
        if (failWrite) return info({ code: -8 });
        if (confirm) {
          if (method === 'player_set_loop') loop = message.type;
          if (method === 'player_play_index') current = queue[message.index];
          if (method === 'player_play_music') {
            current = message.startaudioid;
            const items = JSON.parse(message.music).payload.audio_items;
            position = items.find(
              (i: { item_id: { audio_id: string } }) => i.item_id.audio_id === current,
            ).stream.offset_in_ms;
            status = 1;
            loop = 1;
          }
          if (method === 'player_play_operation') status = message.action === 'pause' ? 2 : 1;
        }
        return new Response(failReceipt ? '{"code":0,"data":' : '{"code":0,"data":{"code":0}}');
      }
      throw new Error('Unexpected endpoint ' + url.pathname);
    },
  );
  return {
    cloud,
    writes,
    requests,
    listId,
    setQueue: (v: string[]) => (queue = v),
    fail: () => (failWrite = true),
    noConfirm: () => (confirm = false),
    failLists: () => (failLists = true),
    failStatus: () => (failStatus = true),
    failSongs: () => (failSongs = true),
    failReceipt: () => (failReceipt = true),
    source: () => (source = true),
    noSource: () => (source = false),
    unavailable: () => (available = false),
    pause: () => (status = 2),
    switchAccount: () => (session = { ...session, userId: 'other' }),
  };
}
test('Music browsing preserves long IDs, sanitizes metadata and never issues playback commands', async () => {
  const f = fixture(),
    page = await f.cloud.music('speaker');
  assert.equal(page.playlists[0].id, f.listId);
  assert.equal(page.mode, 'shuffle');
  assert.equal(page.currentId, 'audio-0');
  assert.equal(page.tracks.length, 2);
  assert.equal(f.writes.length, 0);
  assert.ok(!JSON.stringify(page).includes('private') && !JSON.stringify(page).includes('token'));
  assert.equal(page.tracks[1].title, '歌曲 audio-1');
});
test('an unreadable player leaves the catalogued playlists and their songs accessible', async () => {
  const f = fixture();
  f.failStatus();
  const queue = await f.cloud.music('speaker');
  assert.match(queue.queueError!, /暂时无法读取/);
  assert.equal(queue.mode, null);
  assert.equal(queue.total, undefined);
  assert.equal(queue.playlists[0].id, f.listId);
  const list = await f.cloud.music('speaker', f.listId);
  assert.equal(list.tracks.length, 50);
  assert.equal(f.writes.length, 0);
});
test('an unreadable source playlist leaves the observed device queue available', async () => {
  const f = fixture();
  f.source();
  f.failSongs();
  const page = await f.cloud.music('speaker');
  assert.equal(page.sourceListId, undefined);
  assert.equal(page.deviceQueueCount, 2);
  assert.deepEqual(
    page.tracks.map((track) => track.id),
    ['audio-0', 'audio-1'],
  );
  assert.equal(f.writes.length, 0);
});
test('a song selection with a broken acknowledgement succeeds only after checking the new track', async () => {
  const f = fixture();
  f.failReceipt();
  await f.cloud.playMusic('speaker', { listId: 'queue', trackId: 'audio-1', index: 1 });
  assert.equal((await f.cloud.music('speaker')).currentId, 'audio-1');
  assert.deepEqual(
    f.writes.map((write) => write.method),
    ['player_play_index'],
  );
});
test('Playlist pages expose native audio IDs rather than legacy song IDs and exhaust their cursor', async () => {
  const f = fixture(),
    page = await f.cloud.music('speaker', f.listId);
  assert.equal(page.total, 51);
  assert.equal(page.nextOffset, 50);
  assert.equal(page.tracks[1].id, 'audio-1');
  assert.equal(f.writes.length, 0);
  const more = await f.cloud.music('speaker', f.listId, 50);
  assert.equal(more.tracks[0].index, 50);
  assert.equal(more.nextOffset, undefined);
});
test('Current playback resolves all 367 songs from a small device cache without writes', async () => {
  const f = fixture(367);
  f.source();
  f.setQueue(Array.from({ length: 19 }, (_, i) => `audio-${i}`));
  const first = await f.cloud.music('speaker');
  assert.equal(first.total, 367);
  assert.equal(first.sourceListId, f.listId);
  assert.equal(first.deviceQueueCount, 19);
  const all = [...first.tracks];
  let cursor = first.nextOffset;
  while (cursor !== undefined) {
    const page = await f.cloud.music('speaker', 'queue', cursor);
    all.push(...page.tracks);
    cursor = page.nextOffset;
  }
  assert.equal(all.length, 367);
  assert.equal(all[366].index, 366);
  assert.equal(new Set(all.map((s) => s.id)).size, 367);
  assert.equal(f.writes.length, 0);
});
test('A failed catalogue still leaves the cached queue available', async () => {
  const f = fixture();
  f.failLists();
  const page = await f.cloud.music('speaker');
  assert.equal(page.tracks.length, 2);
  assert.match(page.playlistError!, /歌单/);
  assert.equal(f.writes.length, 0);
});
test('Queue selection resolves the live index and confirms the selected song', async () => {
  const f = fixture();
  await f.cloud.playMusic('speaker', { listId: 'queue', trackId: 'audio-1', index: 0 });
  assert.deepEqual(f.writes, [
    { method: 'player_play_index', message: { media: 'app_ios', index: 1 } },
  ]);
});
test('Removed queue songs, changed source playlists and changed indices cannot write', async () => {
  const f = fixture();
  f.setQueue(['audio-0']);
  await assert.rejects(
    f.cloud.playMusic('speaker', { listId: 'queue', trackId: 'audio-1', index: 1 }),
    /队列已变化/,
  );
  await assert.rejects(
    f.cloud.playMusic('speaker', {
      listId: 'queue',
      sourceListId: f.listId,
      trackId: 'audio-1',
      index: 1,
    }),
    /歌单已变化/,
  );
  await assert.rejects(
    f.cloud.playMusic('speaker', { listId: f.listId, trackId: 'audio-0', index: 1 }),
    /内容已变化/,
  );
  await assert.rejects(
    f.cloud.playMusic('speaker', { listId: 'other', trackId: 'audio-0', index: 0 }),
    /歌单已不可用/,
  );
  assert.equal(f.writes.length, 0);
});
test('Protocol-3 point selection includes the full list, exact 64-bit favorite ID and authenticated resources', async () => {
  const f = fixture(367);
  f.source();
  await f.cloud.playMusic('speaker', {
    listId: 'queue',
    sourceListId: f.listId,
    trackId: 'audio-270',
    index: 270,
  });
  assert.equal(f.writes.filter((w) => w.method === 'player_play_music').length, 1);
  const { method, message } = f.writes[0];
  assert.equal(method, 'player_play_music');
  assert.equal(message.startaudioid, 'audio-270');
  assert.ok(String(message.music).includes(`"favorites_id":${f.listId}`));
  const payload = JSON.parse(String(message.music)).payload;
  assert.equal(payload.audio_items.length, 367);
  assert.equal(payload.audio_items[270].item_id.cp.id, 'cp-270');
  assert.equal(payload.audio_items[270].stream.authentication, true);
  assert.equal(payload.audio_items[270].stream.duration_in_ms, 240000);
});
test('Unavailable resources fail before issuing any playback command', async () => {
  const f = fixture();
  f.unavailable();
  await assert.rejects(
    f.cloud.playMusic('speaker', { listId: f.listId, trackId: 'audio-1', index: 1 }),
    /播放资源/,
  );
  assert.equal(f.writes.length, 0);
});
test('An accepted but ignored song selection reports failure and never retries the write', async () => {
  const f = fixture();
  f.noConfirm();
  await assert.rejects(
    f.cloud.playMusic('speaker', { listId: f.listId, trackId: 'audio-1', index: 1 }),
    /未开始播放/,
  );
  assert.equal(f.writes.length, 1);
});
test('Seek changes position once and restores original shuffle and paused status', async () => {
  const f = fixture();
  f.source();
  f.pause();
  await f.cloud.seek('speaker', 12000, 'audio-0');
  assert.deepEqual(
    f.writes.map((w) => w.method),
    ['player_play_music', 'player_set_loop', 'player_play_operation'],
  );
  const p = JSON.parse(String(f.writes[0].message.music)).payload;
  assert.equal(p.audio_items[0].stream.offset_in_ms, 12000);
  assert.equal(p.audio_items[1].stream.offset_in_ms, 0);
});
test('Seek rejects stale track IDs, invalid positions and unsupported sources before writes', async () => {
  const f = fixture();
  await assert.rejects(f.cloud.seek('speaker', 12000, 'audio-old'), /歌曲已变化/);
  await assert.rejects(f.cloud.seek('speaker', 240000, 'audio-0'), /超出/);
  await assert.rejects(f.cloud.seek('speaker', 12000, 'audio-0'), /不支持/);
  for (const p of [-1, NaN, Infinity, 1.2, 86400001])
    await assert.rejects(f.cloud.seek('speaker', p, 'audio-0'));
  assert.equal(f.writes.length, 0);
});
test('An ignored seek fails actual-position confirmation without replaying the command', async () => {
  const f = fixture();
  f.source();
  f.noConfirm();
  await assert.rejects(f.cloud.seek('speaker', 12000, 'audio-0'), /尚未确认所选位置/);
  assert.equal(f.writes.length, 1);
});
test('Playback modes use verified codes and wait for readback', async () => {
  const f = fixture();
  for (const [mode, code] of [
    ['single', 0],
    ['list', 1],
    ['shuffle', 3],
  ] as const) {
    assert.equal(await f.cloud.setMusicMode('speaker', mode), mode);
    assert.equal(f.writes.at(-1)?.message.type, code);
  }
  assert.equal(f.writes.length, 3);
});
test('Mode confirmation failure never retries the control command', async () => {
  const f = fixture();
  f.noConfirm();
  await assert.rejects(f.cloud.setMusicMode('speaker', 'single'), /尚未回读确认/);
  assert.equal(f.writes.length, 1);
});
test('Nested device errors surface without retry', async () => {
  const f = fixture();
  f.fail();
  await assert.rejects(f.cloud.setMusicMode('speaker', 'single'), /未接受/);
  assert.equal(f.writes.length, 1);
});
test('Invalid selections, mode and pagination fail before requests', async () => {
  const f = fixture();
  for (const value of [-1, 1.2, 10001]) {
    await assert.rejects(f.cloud.music('speaker', 'queue', value));
    await assert.rejects(
      f.cloud.playMusic('speaker', { listId: 'queue', trackId: 'audio-0', index: value }),
    );
  }
  assert.throws(() => speakerModeCode('wrong' as never));
  assert.throws(() =>
    validateSpeakerSelection({ listId: 'https://remote', trackId: 'a', index: 0 }),
  );
  assert.equal(f.requests.length, 0);
});
