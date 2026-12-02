import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { demoSnapshot, defaultSettings } from '../shared/demo';
import { orderScope } from '../shared/device-ui';
import {
  selectTraySpeaker,
  traySpeakerDevices,
  validateTraySpeakerTargets,
} from '../shared/tray-speaker';
import { validateSettings } from '../electron/validation';
import { settingsEqual, mergeSettingsDraft } from '../shared/settings-draft';
import { HomeService } from '../electron/service';
import { Store } from '../electron/store';

function fixture() {
  const snapshot = demoSnapshot();
  snapshot.mode = 'live';
  snapshot.account = { id: 'account-a', name: 'A' };
  snapshot.homeId = 'home-a';
  const original = snapshot.devices.find((device) => device.kind === 'speaker')!;
  snapshot.devices = [
    {
      ...structuredClone(original),
      did: 'speaker-a',
      name: '客厅音箱',
      homeId: 'home-a',
      online: false,
    },
    {
      ...structuredClone(original),
      did: 'speaker-b',
      name: '卧室音箱',
      homeId: 'home-a',
      online: true,
    },
    { ...structuredClone(original), did: 'speaker-other', homeId: 'home-b', online: true },
    {
      ...structuredClone(original),
      did: 'camera',
      model: 'chuangmi.camera.test',
      homeId: 'home-a',
      online: true,
    },
  ];
  return snapshot;
}

test('automatic tray music selection preserves first-online behavior only among current-home speakers', () => {
  const snapshot = fixture();
  assert.deepEqual(
    traySpeakerDevices(snapshot).map((device) => device.did),
    ['speaker-a', 'speaker-b'],
  );
  assert.equal(selectTraySpeaker(snapshot).speaker?.did, 'speaker-b');
  assert.equal(
    selectTraySpeaker(snapshot, { [orderScope(snapshot)]: '' }).speaker?.did,
    'speaker-b',
  );
  snapshot.devices[1].online = false;
  assert.equal(selectTraySpeaker(snapshot).speaker?.did, 'speaker-a');
});

test('an explicit offline or missing tray speaker never falls back to another device', () => {
  const snapshot = fixture(),
    scope = orderScope(snapshot);
  const offline = selectTraySpeaker(snapshot, { [scope]: 'speaker-a' });
  assert.equal(offline.speaker?.did, 'speaker-a');
  assert.equal(offline.unavailable, true);
  for (const did of ['removed-speaker', 'speaker-other', 'camera']) {
    const selected = selectTraySpeaker(snapshot, { [scope]: did });
    assert.equal(selected.speaker, undefined);
    assert.equal(selected.target, did);
    assert.equal(selected.unavailable, true);
  }
});

test('tray music preferences remain independent for accounts, homes and demo mode', () => {
  const first = fixture(),
    second = { ...first, account: { id: 'account-b', name: 'B' } };
  const otherHome = { ...first, homeId: 'home-b' };
  const targets = {
    [orderScope(first)]: 'speaker-a',
    [orderScope(second)]: 'speaker-b',
    [orderScope(otherHome)]: 'speaker-other',
  };
  assert.equal(selectTraySpeaker(first, targets).speaker?.did, 'speaker-a');
  assert.equal(selectTraySpeaker(second, targets).speaker?.did, 'speaker-b');
  assert.equal(selectTraySpeaker(otherHome, targets).speaker?.did, 'speaker-other');
  assert.equal(selectTraySpeaker({ ...first, mode: 'demo' }, targets).target, '');
});

test('tray speaker validation copies canonical bounded scopes and explicit automatic values', () => {
  const raw = { '["account-a","home-a"]': 'speaker-a', '["demo","demo-home"]': '' };
  const validated = validateTraySpeakerTargets(raw);
  assert.deepEqual(validated, raw);
  assert.notEqual(validated, raw);
  assert.deepEqual(validateTraySpeakerTargets({}), {});
  assert.deepEqual(validateTraySpeakerTargets(Object.assign(Object.create(null), raw)), raw);
});

test('tray speaker validation rejects unsafe scopes, ids, prototypes and oversized input', () => {
  const scope = '["account-a","home-a"]';
  for (const raw of [null, [], '', 1, { nope: 'speaker-a' }]) {
    assert.throws(() => validateTraySpeakerTargets(raw), /托盘音箱/);
  }
  for (const key of [
    '__proto__',
    'constructor',
    'prototype',
    '["a"]',
    '["a","b","c"]',
    '[1,"home"]',
    '["","home"]',
    '["a", "home"]',
    '["a","bad\\nkey"]',
    JSON.stringify(['a'.repeat(201), 'h']),
  ])
    assert.throws(() => validateTraySpeakerTargets({ [key]: 'speaker-a' }), /托盘音箱/);
  for (const id of [
    null,
    12,
    {},
    'bad\nvalue',
    'with space',
    'bad;value',
    '__proto__',
    'x'.repeat(201),
  ])
    assert.throws(() => validateTraySpeakerTargets({ [scope]: id }), /托盘音箱/);
  assert.throws(
    () => validateTraySpeakerTargets(Object.create({ [scope]: 'speaker-a' })),
    /托盘音箱/,
  );
  assert.throws(
    () =>
      validateTraySpeakerTargets(
        Object.defineProperty({}, scope, { enumerable: true, get: () => 'speaker-a' }),
      ),
    /托盘音箱/,
  );
  assert.throws(
    () =>
      validateTraySpeakerTargets(
        Object.fromEntries(
          Array.from({ length: 501 }, (_, index) => [
            JSON.stringify(['account', `home-${index}`]),
            'speaker-a',
          ]),
        ),
      ),
    /托盘音箱/,
  );
});

test('tray speaker draft merges independent scopes and becomes clean after validated save', () => {
  const scope = '["account-a","home-a"]',
    other = '["account-a","home-b"]';
  const base = { ...defaultSettings, traySpeakerTargets: { [scope]: 'speaker-a', [other]: '' } };
  const local = {
    ...base,
    traySpeakerTargets: { ...base.traySpeakerTargets, [scope]: 'speaker-b' },
  };
  const remote = {
    ...base,
    traySpeakerTargets: { ...base.traySpeakerTargets, [other]: 'speaker-c' },
  };
  const merged = mergeSettingsDraft(base, local, remote);
  assert.deepEqual(merged.conflicts, []);
  assert.deepEqual(merged.settings.traySpeakerTargets, {
    [scope]: 'speaker-b',
    [other]: 'speaker-c',
  });
  const saved = validateSettings(merged.settings);
  assert.ok(settingsEqual(mergeSettingsDraft(base, merged.settings, saved).settings, saved));
});

test('tray speaker preferences survive settings persistence and a restarted service', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mihome-tray-speaker-'));
  try {
    const store = new Store(directory),
      service = new HomeService(
        store,
        () => {},
        async () => {},
      );
    await service.init();
    await service.setDemo(true);
    const targets = {
      [orderScope(service.snapshot)]: 'demo-speaker',
      '["account-a","home-a"]': 'speaker-b',
    };
    await service.saveSettings({ ...service.snapshot.settings, traySpeakerTargets: targets });
    assert.deepEqual(
      JSON.parse(await readFile(path.join(directory, 'settings.json'), 'utf8')).traySpeakerTargets,
      targets,
    );
    const restarted = new HomeService(
      store,
      () => {},
      async () => {},
    );
    await restarted.init();
    await restarted.setDemo(true);
    assert.deepEqual(restarted.snapshot.settings.traySpeakerTargets, targets);
    assert.equal(
      selectTraySpeaker(restarted.snapshot, restarted.snapshot.settings.traySpeakerTargets).speaker
        ?.did,
      'demo-speaker',
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
