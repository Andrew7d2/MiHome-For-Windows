import assert from 'node:assert/strict';
import test from 'node:test';
import { HomeService } from '../electron/service';
import { Store } from '../electron/store';
import { demoSnapshot } from '../shared/demo';
import type { AuthSession, DeviceSpec, MijiaClient } from '../electron/protocol';
import type { SpeakerPlayerState } from '../electron/protocol/speaker';

test(
  'playback readback does not wait for artwork, and old song enrichment cannot overwrite a new song',
  { timeout: 3000 },
  async () => {
    const speaker = demoSnapshot().devices.find((device) => device.kind === 'speaker')!;
    let trackId = 'first',
      propertyReads = 0;
    const pending = new Map<string, (state: SpeakerPlayerState) => void>();
    const store = new Store('unused-speaker-fixture');
    store.read = async (_name, fallback) => structuredClone(fallback);
    store.save = async () => {};
    const spec: DeviceSpec = {
      model: speaker.model,
      specType: 'fixture',
      description: '音箱',
      properties: speaker.properties.map((p) => ({
        ...p,
        service: 'speaker',
        serviceDescription: '音箱',
      })),
      actions: speaker.actions.map((a) => ({
        ...a,
        service: 'speaker',
        serviceDescription: '音箱',
      })),
    };
    const fast = (): SpeakerPlayerState => ({
      status: 1,
      volume: 20,
      track: { id: trackId, title: trackId, artist: '', position: 1000, positionAt: Date.now() },
    });
    const client = {
      setSession() {},
      getSession: () => ({ userId: 'fixture' }),
      accountKey: () => 'fixture',
      listHomes: async () => [{ id: '1', name: '家', rooms: [] }],
      listDevices: async () => [{ ...speaker, homeId: '1' }],
      listScenes: async () => [],
      getSpec: async () => spec,
      readProperties: async () => {
        propertyReads++;
        return speaker.properties.map((p) => ({
          did: speaker.did,
          siid: p.siid,
          piid: p.piid,
          code: 0,
          value: p.value,
        }));
      },
      getSpeakerState: (_did: string, metadata = true) =>
        metadata
          ? new Promise<SpeakerPlayerState>((resolve) => pending.set(trackId, resolve))
          : Promise.resolve(fast()),
      playSpeakerMusic: async () => {
        trackId = 'second';
      },
    };
    const service = new HomeService(
      store,
      () => {},
      async () => {},
      client as unknown as MijiaClient,
    );
    await service.init({ userId: 'fixture' } as AuthSession);
    assert.ok(pending.has('first'));
    const before = propertyReads;
    const result = await service.playSpeakerMusic(speaker.did, {
      listId: 'queue',
      trackId: 'second',
      index: 1,
    });
    assert.equal(result.nowPlaying?.id, 'second');
    assert.equal(propertyReads, before, 'Music commands need only playback readback');
    pending.get('first')!({ status: 1, track: { id: 'first', title: '旧歌', artist: '旧歌手' } });
    await Promise.resolve();
    assert.equal(service.snapshot.devices[0].nowPlaying?.title, 'second');
    pending.get('second')!({
      status: 2,
      track: { id: 'second', title: '新歌', artist: '新歌手', position: 99 },
    });
    await Promise.resolve();
    assert.equal(service.snapshot.devices[0].nowPlaying?.title, '新歌');
    assert.equal(
      service.snapshot.devices[0].nowPlaying?.position,
      1000,
      'Metadata must not rewind progress',
    );
  },
);
