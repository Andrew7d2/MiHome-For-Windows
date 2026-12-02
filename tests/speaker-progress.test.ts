import assert from 'node:assert/strict';
import test from 'node:test';
import { protocol3Music } from '../electron/protocol/speaker-music-payload';
import { playbackTime, speakerPosition } from '../shared/speaker-progress';

const rows = [
  {
    audioID: 'audio-1',
    origin: 'xiaowei',
    originSongID: 'provider-1',
    playUrl: 'https://audio.example/auth',
    authentication: true,
    duration: 240,
  },
  {
    audioID: 'audio-2',
    origin: 'xiaowei',
    originSongID: 'provider-2',
    playUrl: 'https://audio.example/auth2',
    authentication: false,
    duration: 180,
  },
];
test('Native payload retains exact favorite IDs and uses milliseconds without exposing or changing auth', () => {
  const encoded = protocol3Music(rows, '9007199254740993123', 'audio-2', 12000);
  assert.ok(encoded.music.includes('"favorites_id":9007199254740993123'));
  const payload = JSON.parse(encoded.music).payload;
  assert.equal(payload.audio_items[1].stream.offset_in_ms, 12000);
  assert.equal(payload.audio_items[0].stream.offset_in_ms, 0);
  assert.equal(payload.audio_items[0].stream.authentication, true);
  assert.equal(payload.audio_items[1].stream.authentication, false);
  assert.equal(payload.needs_loadmore, false);
});
test('Unavailable selected songs and unsafe resource URLs cannot create a play command', () => {
  for (const change of [
    { unplayableCode: 4 },
    { playUrl: 'javascript:alert(1)' },
    { playUrl: '' },
    { playUrl: 'https://user:pass@audio.example/a' },
    { origin: '' },
  ])
    assert.throws(() => protocol3Music([{ ...rows[0], ...change }], '12', 'audio-1'));
});
test('Playback clock freezes while paused or stale and stays within duration and sync limits', () => {
  const track = {
    title: 'a',
    artist: 'b',
    updatedAt: 1000,
    positionAt: 2000,
    stale: false,
    position: 10000,
    duration: 60000,
  };
  assert.equal(speakerPosition(track, true, 7000), 15000);
  assert.equal(speakerPosition(track, false, 7000), 10000);
  assert.equal(speakerPosition({ ...track, stale: true }, true, 7000), 10000);
  assert.equal(speakerPosition(track, true, 100000), 40000);
  assert.equal(speakerPosition({ ...track, position: 59000 }, true, 7000), 60000);
  assert.equal(playbackTime(243252), '4:03');
  assert.equal(playbackTime(0), '0:00');
});
