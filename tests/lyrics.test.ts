import test from 'node:test';
import assert from 'node:assert/strict';
import { currentLyric, parseLyrics } from '../shared/lyrics';
import { qqLyricKey, readQqLyrics } from '../electron/protocol/lyrics';
test('LRC timestamps, repeated time tags and encoded content stay ordered and bounded', () => {
  assert.deepEqual(
    parseLyrics('[ar:fixture]\n[00:01.50][00:03.00]测试&#32;歌词\n[00:02.00]第二行'),
    [
      { at: 1500, text: '测试 歌词' },
      { at: 2000, text: '第二行' },
      { at: 3000, text: '测试 歌词' },
    ],
  );
  assert.deepEqual(parseLyrics('not timed'), []);
  assert.deepEqual(parseLyrics('x'.repeat(128 * 1024 + 1)), []);
});
test('a single lyric follows playback time, holds while paused and never advances stale state', () => {
  const track = {
    lyrics: [
      { at: 1000, text: '第一行' },
      { at: 3000, text: '第二行' },
    ],
    position: 1500,
    positionAt: 10_000,
    updatedAt: 10_000,
    stale: false,
  };
  assert.equal(currentLyric(track, true, 12_000), '第二行');
  assert.equal(currentLyric(track, false, 12_000), '第一行');
  assert.equal(currentLyric({ ...track, stale: true }, true, 12_000), '歌词等待同步');
  assert.equal(currentLyric(undefined, true, 12_000), '暂无歌词');
});
test('lyrics use the exact supported provider ID without credentials, and unavailable lyrics are optional', async () => {
  assert.equal(qqLyricKey({ cpName: 'xiaowei', cpId: '123456789' }), '123456789');
  assert.equal(qqLyricKey({ cpName: 'other', cpId: '123' }), undefined);
  assert.equal(qqLyricKey({ cpName: 'qq', cpId: '../secret' }), undefined);
  const lines = await readQqLyrics('123456789', async (url, init) => {
    const parsed = new URL(String(url));
    assert.equal(parsed.hostname, 'c.y.qq.com');
    assert.equal(parsed.searchParams.get('musicid'), '123456789');
    assert.deepEqual(init?.headers, { Referer: 'https://y.qq.com/' });
    return new Response(JSON.stringify({ code: 0, lyric: '[00:01.00]模拟歌词' }));
  });
  assert.deepEqual(lines, [{ at: 1000, text: '模拟歌词' }]);
  assert.deepEqual(
    await readQqLyrics('123', async () => new Response(JSON.stringify({ code: 1101 }))),
    [],
  );
});
