import assert from 'node:assert/strict';
import test from 'node:test';
import os from 'node:os';
import path from 'node:path';
import { HomeService } from '../electron/service';
import { Store } from '../electron/store';
import { demoSnapshot } from '../shared/demo';
import type { MijiaClient } from '../electron/protocol';
import type { SpeakerMusicPage, SpeakerPlayMode } from '../shared/speaker-music';
function fixture(client: Partial<MijiaClient> = {}) {
  const service = new HomeService(
    new Store(path.join(os.tmpdir(), 'mihome-music-unit-unused')),
    () => {},
    async () => {},
    client as MijiaClient,
  );
  service.snapshot = demoSnapshot();
  const did = service.snapshot.devices.find((d) => d.kind === 'speaker')!.did;
  return { service, did };
}
test('Demo music selection and mode changes stay local', async () => {
  const { service, did } = fixture();
  const initial = await service.speakerMusic(did);
  assert.equal(initial.playlists.length, 2);
  const page = await service.speakerMusic(did, 'demo-evening');
  const selected = page.tracks[1];
  const device = await service.playSpeakerMusic(did, {
    listId: page.listId,
    trackId: selected.id,
    index: selected.index,
  });
  assert.equal(device.nowPlaying?.title, selected.title);
  const sought = await service.seekSpeaker(did, 60000, selected.id);
  assert.equal(sought.nowPlaying?.position, 60000);
  await assert.rejects(service.seekSpeaker(did, 60000, 'old-track'), /已变化/);
  assert.equal(await service.setSpeakerMode(did, 'single'), 'single');
  assert.equal((await service.speakerMusic(did)).mode, 'single');
});
test('Music methods reject offline or non-speaker devices before calling the protocol', async () => {
  const { service, did } = fixture();
  service.snapshot.devices.find((d) => d.did === did)!.online = false;
  await assert.rejects(service.speakerMusic(did), /离线/);
  await assert.rejects(service.setSpeakerMode(did, 'list'), /离线/);
  await assert.rejects(service.seekSpeaker(did, 1000, 'song'), /离线/);
  const other = service.snapshot.devices.find((d) => d.kind !== 'speaker')!;
  await assert.rejects(service.speakerMusic(other.did), /离线或已移除/);
});

test('A seek completing after switching accounts cannot update the new household', async () => {
  let finish!: () => void;
  const { service, did } = fixture({
    getSession: () => ({ userId: 'demo' }) as never,
    setSession: () => {},
    seekSpeaker: () => new Promise((resolve) => (finish = resolve)),
  });
  service.snapshot.mode = 'live';
  const pending = service.seekSpeaker(did, 5000, 'song');
  await Promise.resolve();
  await service.setDemo(false);
  finish();
  await assert.rejects(pending, /家庭已切换/);
});
test('An outstanding music response is discarded after leaving the account scope', async () => {
  let finish!: (value: SpeakerMusicPage) => void;
  const { service, did } = fixture({
    getSession: () => ({ userId: 'demo' }) as never,
    setSession: () => {},
    getSpeakerMusic: () => new Promise((resolve) => (finish = resolve)),
  });
  service.snapshot.mode = 'live';
  const pending = service.speakerMusic(did);
  await service.setDemo(false);
  finish({ listId: 'queue', playlists: [], tracks: [], mode: 'list' });
  await assert.rejects(pending, /家庭已切换/);
});
test('Mode confirmation from a previous account cannot update the new session', async () => {
  let finish!: (value: SpeakerPlayMode) => void;
  const { service, did } = fixture({
    getSession: () => ({ userId: 'demo' }) as never,
    setSession: () => {},
    setSpeakerMode: () => new Promise((resolve) => (finish = resolve)),
  });
  service.snapshot.mode = 'live';
  const pending = service.setSpeakerMode(did, 'single');
  await Promise.resolve();
  await service.setDemo(false);
  finish('single');
  await assert.rejects(pending, /家庭已切换/);
});
