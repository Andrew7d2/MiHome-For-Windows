import test from 'node:test';
import assert from 'node:assert/strict';
import { demoSnapshot } from '../shared/demo';
import { playbackLabel, speakerPlaying } from '../shared/speaker';
import { projectDeviceState } from '../electron/device-state';
import type { DeviceSpec } from '../electron/protocol';

test('speaker enums include the actual Pause and Stop spellings and unknown remains unknown', () => {
  for (const label of ['播放中', 'Playing']) assert.equal(playbackLabel(label), true);
  for (const label of ['Pause', 'Paused', 'Stop', 'Stopped', '已暂停'])
    assert.equal(playbackLabel(label), false);
  assert.equal(playbackLabel('buffering'), null);
  const d = demoSnapshot().devices.find((d) => d.kind === 'speaker')!;
  const p = d.properties.find((p) => p.name === 'playing-state')!;
  p.value = 1;
  assert.equal(speakerPlaying(d), true);
  p.value = 2;
  assert.equal(speakerPlaying(d), false);
  p.status = 'stale';
  assert.equal(speakerPlaying(d), null);
  p.status = 'ok';
  d.online = false;
  assert.equal(speakerPlaying(d), null);
});

test('a successful speaker state read confirms unchanged state even with an old last-change timestamp; failed reads do not', () => {
  const d = demoSnapshot().devices.find((d) => d.kind === 'speaker')!;
  const spec: DeviceSpec = {
    model: d.model,
    specType: 'fixture',
    description: 'speaker',
    actions: [],
    properties: d.properties.map((p) => ({ ...p, service: 'speaker', serviceDescription: '音箱' })),
  };
  const at = Date.now(),
    old = at - 86400000;
  const fresh = projectDeviceState(
    d,
    spec,
    {
      status: 'received',
      results: spec.properties.map((p) => ({
        did: d.did,
        siid: p.siid,
        piid: p.piid,
        code: 0,
        value: p.name === 'volume' ? 17 : 1,
        updatedAt: old,
      })),
    },
    at,
  );
  assert.equal(speakerPlaying(fresh), true);
  assert.equal(fresh.properties[0].status, 'ok');
  assert.equal(fresh.properties[0].updatedAt, old);
  const failed = projectDeviceState(fresh, spec, { status: 'failed' }, at + 1);
  assert.equal(speakerPlaying(failed), null);
  assert.equal(failed.properties[0].updatedAt, old);
});
