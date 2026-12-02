import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultSettings } from '../shared/demo';
import { mergeSettingsDraft, settingsEqual } from '../shared/settings-draft';
import { validateSettings } from '../electron/validation';
import { captureSettings, selectSettings } from '../shared/scoped-settings';

test('saved alert switches are clean after validation changes field order', () => {
  for (const enabled of [false, true]) {
    const base = selectSettings(structuredClone(defaultSettings), 'account', 'home');
    const draft = {
      ...base,
      maintenanceAlerts: { battery: 20, consumable: 10, enabled },
      hiddenPages: ['vacuum', 'security'],
    };
    const saved = captureSettings(validateSettings(draft), 'account', 'home');
    const result = mergeSettingsDraft(base, draft, saved);
    assert.ok(settingsEqual(result.settings, saved));
    assert.deepEqual(result.conflicts, []);
    assert.equal(saved.maintenanceAlerts?.enabled, enabled);
    assert.ok(settingsEqual(saved, validateSettings(JSON.parse(JSON.stringify(saved)))));
  }
});

test('settings equality ignores object field order and absent optional values, retaining array order', () => {
  assert.ok(settingsEqual({ a: 1, nested: { b: 2, a: 1 } }, { nested: { a: 1, b: 2 }, a: 1 }));
  assert.ok(settingsEqual({ optional: undefined }, {}));
  assert.ok(!settingsEqual({ enabled: false }, { enabled: true }));
  assert.ok(!settingsEqual(['a', 'b'], ['b', 'a']));
  assert.ok(!settingsEqual({ a: NaN }, { a: null }));
});

test('a normalized save acknowledgement keeps edits made during saving', () => {
  const submitted = {
    ...defaultSettings,
    maintenanceAlerts: { battery: 20, consumable: 10, enabled: false },
  };
  const saved = validateSettings(submitted);
  const newerDraft = { ...submitted, refreshSeconds: 180 };
  const result = mergeSettingsDraft(submitted, newerDraft, saved);
  assert.equal(result.settings.refreshSeconds, 180);
  assert.equal(result.settings.maintenanceAlerts?.enabled, false);
  assert.ok(!settingsEqual(result.settings, saved));
  assert.deepEqual(result.conflicts, []);
});

test('unsaved form changes merge with a newer tray layout without losing either edit', () => {
  const base = structuredClone(defaultSettings);
  const local = { ...base, electricityPrice: 0.8 };
  const remote = { ...base, trayColumns: 1 as const };
  const result = mergeSettingsDraft(base, local, remote);
  assert.equal(result.settings.electricityPrice, 0.8);
  assert.equal(result.settings.trayColumns, 1);
  assert.deepEqual(result.conflicts, []);
});
test('simultaneous same-field edits require explicit conflict acknowledgement', () => {
  const base = structuredClone(defaultSettings);
  const result = mergeSettingsDraft(
    base,
    { ...base, electricityPrice: 0.8 },
    { ...base, electricityPrice: 0.9 },
  );
  assert.equal(result.settings.electricityPrice, 0.8);
  assert.deepEqual(result.conflicts, ['electricityPrice']);
  assert.deepEqual(mergeSettingsDraft(base, result.settings, result.settings).conflicts, []);
});
test('scoped map edits preserve another household and independent sensor sources', () => {
  const base = {
    ...defaultSettings,
    environmentSources: { a: { temperature: 'old', humidity: 'old' } },
  };
  const local = { ...base, environmentSources: { a: { temperature: 'local', humidity: 'old' } } };
  const remote = {
    ...base,
    environmentSources: {
      a: { temperature: 'old', humidity: 'remote' },
      b: { temperature: 'b', humidity: 'b' },
    },
  };
  const result = mergeSettingsDraft(base, local, remote);
  assert.deepEqual(result.settings.environmentSources, {
    a: { temperature: 'local', humidity: 'remote' },
    b: { temperature: 'b', humidity: 'b' },
  });
  assert.deepEqual(result.conflicts, []);
});

test('opening tariff usage identity and hotkey action are indivisible during rebase', () => {
  const base = {
    ...defaultSettings,
    electricityTariff: {
      mode: 'tiered' as const,
      tierCycle: 'month' as const,
      periods: [{ startMinute: 0, price: 0.6 }],
      tiers: [{ upTo: null, price: 0.6 }],
      openingUsage: { scope: 'a', cycle: '2026-10', kwh: 10 },
    },
    homeActionShortcuts: { a: { action: 'lights-off' as const, shortcut: 'Ctrl+Alt+L' } },
  };
  const local = structuredClone(base);
  local.electricityTariff.openingUsage.kwh = 20;
  local.homeActionShortcuts.a.shortcut = 'Ctrl+Alt+K';
  const remote = {
    ...structuredClone(base),
    homeActionShortcuts: {
      a: { action: 'scene' as const, sceneId: 'scene-1', shortcut: 'Ctrl+Alt+L' },
    },
  };
  remote.electricityTariff.openingUsage.scope = 'b';
  const result = mergeSettingsDraft(base, local, remote);
  assert.deepEqual(result.settings.electricityTariff?.openingUsage, {
    scope: 'a',
    cycle: '2026-10',
    kwh: 20,
  });
  assert.deepEqual(result.settings.homeActionShortcuts?.a, {
    action: 'lights-off',
    shortcut: 'Ctrl+Alt+K',
  });
  assert.deepEqual(result.conflicts.sort(), [
    'electricityTariff.openingUsage',
    'homeActionShortcuts.a',
  ]);
});

test('a selected weather city rebases without losing an unrelated unsaved setting or mixing coordinates', () => {
  const city = {
    id: 'city-a',
    name: '城市甲',
    region: '甲省',
    country: '中国',
    latitude: 30,
    longitude: 120,
    timezone: 'Asia/Shanghai',
  };
  const base = { ...defaultSettings, weatherLocation: city };
  const latest = {
    ...base,
    weatherLocation: { ...city, id: 'city-b', name: '城市乙', latitude: 40, longitude: 116 },
  };
  const result = mergeSettingsDraft(base, { ...base, electricityPrice: 0.87 }, latest);
  assert.equal(result.settings.electricityPrice, 0.87);
  assert.deepEqual(result.settings.weatherLocation, latest.weatherLocation);
  assert.deepEqual(result.conflicts, []);
  const competing = {
    ...base,
    weatherLocation: { ...city, id: 'city-c', name: '城市丙', latitude: 20 },
  };
  const conflict = mergeSettingsDraft(base, competing, latest);
  assert.deepEqual(conflict.settings.weatherLocation, competing.weatherLocation);
  assert.deepEqual(conflict.conflicts, ['weatherLocation']);
});
