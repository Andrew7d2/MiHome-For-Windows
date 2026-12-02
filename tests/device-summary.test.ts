import test from 'node:test';
import assert from 'node:assert/strict';
import { deviceSummary } from '../shared/device-summary';
import { ENVIRONMENT_GAP_MS } from '../shared/environment';
import { choiceLabel } from '../shared/property-labels';
import type { Device, PropertyView } from '../shared/types';

const now = new Date(2026, 9, 16, 12, 0).getTime();

function property(
  name: string,
  value: unknown,
  unit = '',
  extra: Partial<PropertyView> = {},
): PropertyView {
  return {
    key: '2.1',
    siid: 2,
    piid: 1,
    name,
    description: name,
    format: 'uint16',
    unit,
    access: ['read'],
    value,
    status: 'ok',
    updatedAt: now,
    ...extra,
  };
}

function device(
  kind: Device['kind'],
  properties: PropertyView[],
  extra: Partial<Device> = {},
): Device {
  return {
    did: kind,
    name: kind,
    model: kind === 'washer' ? 'mibx2.washer.t19' : 'lumi.weather.v1',
    roomName: '阳台',
    kind,
    online: true,
    properties,
    actions: [],
    ...extra,
  };
}

function washerState(value = 3, extra: Partial<PropertyView> = {}) {
  return property('status', value, '', {
    key: '2.2',
    piid: 2,
    values: ['关机', '待机中', '暂停中', '工作中', '预约中', '洗涤完成'].map(
      (description, index) => ({ value: index, description }),
    ),
    ...extra,
  });
}

function remaining(value: unknown = 49, extra: Partial<PropertyView> = {}) {
  return property('left-time', value, 'minutes', {
    key: '2.4',
    piid: 4,
    description: '剩余工作时间',
    range: [0, 1440, 1],
    ...extra,
  });
}

test('compact thermometer summary uses explicit units and retains cached readings visibly', () => {
  const sensor = device('sensor', [
    property('temperature', 77, 'fahrenheit'),
    property('relative-humidity', 0.56, 'ratio', { format: 'float' }),
    property('target-temperature', 30, 'celsius'),
  ]);
  assert.deepEqual(deviceSummary(sensor, now), [{ text: '25°C · 56%', stale: false }]);
  assert.deepEqual(deviceSummary({ ...sensor, online: false }, now), [
    { text: '25°C · 56%', stale: true },
  ]);
  assert.deepEqual(
    deviceSummary(
      { ...sensor, properties: sensor.properties.map((p) => ({ ...p, status: 'unavailable' })) },
      now,
    ),
    [],
  );
});

test('fan cards prefer the standard fan service speed and retain current acknowledged settings', () => {
  const speed = property('fan-level', 66, '', {
    siid: 2,
    range: [1, 100, 1],
    access: ['read', 'write'],
    updatedAt: now - 86400000,
  });
  const secondary = property('fan-level', 1, '', { siid: 8, range: [1, 100, 1], updatedAt: now });
  const fan = device(
    'climate',
    [
      secondary,
      speed,
      property('horizontal-swing', false, '', { format: 'bool', access: ['read', 'write'] }),
    ],
    { model: 'xiaomi.fan.p90' },
  );
  assert.deepEqual(deviceSummary(fan, now), [
    { text: '风速 66 / 100', stale: false },
    { text: '左右摆风 关闭', stale: false },
  ]);
  speed.status = 'stale';
  assert.equal(deviceSummary(fan, now)[0].stale, true);
  assert.equal(choiceLabel(property('mode', 1), 'Cool'), '制冷');
  assert.equal(choiceLabel(property('mode', 1), 'Dry'), '除湿');
  assert.equal(choiceLabel(property('mode', 1), 'Heat'), '制热');
});

test('air readings are limited to two lines and unrelated measurements stay off other cards', () => {
  const readings = [
    property('co2-density', 650, 'ppm'),
    property('hcho-density', 0.02, 'mg/m3', { format: 'float' }),
    property('tvoc-density', 0.12, 'mg/m3', { format: 'float' }),
  ];
  assert.deepEqual(deviceSummary(device('sensor', readings, { model: 'shuse.airm.ss006' }), now), [
    { text: 'CO₂ 650 ppm', stale: false },
    { text: '甲醛 0.02 mg/m³', stale: false },
  ]);
  for (const kind of ['plug', 'light', 'switch'] as const)
    assert.deepEqual(deviceSummary(device(kind, readings), now), []);
});

test('meter cards show actual watts including zero, convert kilowatts and prefer fresh measurements', () => {
  const power = property('electric-power', 0.119, 'kilowatt', { format: 'float' });
  const plug = device('plug', [power, property('voltage', 220.5, 'volt')]);
  assert.deepEqual(deviceSummary(plug, now), [
    { text: '当前功率 119 W', stale: false },
    { text: '电压 220.5 V', stale: false },
  ]);
  assert.equal(
    deviceSummary(device('plug', [{ ...power, value: 0 }]), now)[0].text,
    '当前功率 0 W',
  );
  const old = { ...power, value: 1, status: 'stale' as const };
  assert.equal(deviceSummary(device('plug', [old, power]), now)[0].text, '当前功率 119 W');
  for (const extra of [{ online: false }, { properties: [{ ...power, updatedAt: undefined }] }])
    assert.equal(deviceSummary({ ...plug, ...extra }, now)[0].stale, true);
});

test('unknown or invalid power is not zero and settings cannot become measured card values', () => {
  for (const value of [undefined, -1, NaN, '119'])
    assert.deepEqual(
      deviceSummary(device('plug', [property('electric-power', value, 'watt')]), now),
      [{ text: '当前功率 暂不可读', stale: false }],
    );
  assert.deepEqual(
    deviceSummary(
      device('plug', [
        property('on', true, '', { format: 'bool' }),
        property('power-limit', 2000, 'watt'),
        property('target-power', 500, 'watt'),
        property('electric-power', 100, 'watt', { access: ['write'] }),
      ]),
      now,
    ),
    [],
  );
});

test('lights, climate and curtains show labeled values and never treat a target as a current reading', () => {
  assert.deepEqual(
    deviceSummary(
      device('light', [
        property('brightness', 32768, 'percentage', { range: [1, 65535, 1] }),
        property('color-temperature', 4000, 'kelvin'),
      ]),
      now,
    ),
    [
      { text: '亮度 50%', stale: false },
      { text: '色温 4000 K', stale: false },
    ],
  );
  assert.deepEqual(
    deviceSummary(
      device('climate', [
        property('current-temperature', 77, 'fahrenheit'),
        property('target-temperature', 26, 'celsius'),
      ]),
      now,
    ),
    [
      { text: '当前温度 25°C', stale: false },
      { text: '设定温度 26°C', stale: false },
    ],
  );
  assert.deepEqual(
    deviceSummary(device('curtain', [property('target-position', 80, 'percentage')]), now),
    [],
  );
  assert.equal(
    deviceSummary(device('curtain', [property('current-position', 35, 'percentage')]), now)[0].text,
    '当前开合 35%',
  );
});

test('declared status, battery and track information stay readable and visibly cached', () => {
  const vacuum = device('vacuum', [
    property('status', 2, '', { values: [{ value: 2, description: '清扫中' }] }),
    property('battery-level', 68, 'percentage'),
  ]);
  assert.deepEqual(deviceSummary(vacuum, now), [
    { text: '电量 68%', stale: false },
    { text: '清扫中', stale: false },
  ]);
  const speaker = device('speaker', [], {
    nowPlaying: { title: '歌名', artist: '歌手', updatedAt: now, stale: false },
  });
  assert.equal(deviceSummary(speaker, now)[0].text, '歌名 · 歌手');
  assert.equal(deviceSummary({ ...speaker, online: false }, now)[0].stale, true);
  assert.equal(
    deviceSummary(device('camera', [property('on', false, '', { format: 'bool' })]), now)[0].text,
    '摄像头休眠中',
  );
});

test('real washer remaining work time adds a sample-anchored finish estimate while active', () => {
  const washer = device('washer', [remaining(), washerState()]);
  assert.deepEqual(deviceSummary(washer, now), [
    { text: '剩余 49 分钟', stale: false },
    { text: '预计 12:49 结束', stale: false },
  ]);

  assert.equal(deviceSummary(washer, now + 60_000)[1].text, '预计 12:49 结束');
  const midnight = new Date(2026, 9, 16, 23, 50).getTime();
  const crossing = device('washer', [
    remaining(49, { updatedAt: midnight }),
    washerState(3, { updatedAt: midnight }),
  ]);
  assert.match(deviceSummary(crossing, midnight)[1].text, /10\/17.*00:39 结束/);
});

test('idle, paused, reserved and finished washer states never claim an estimated finish', () => {
  for (const state of [0, 1, 2, 4, 5]) {
    const summary = deviceSummary(device('washer', [remaining(), washerState(state)]), now);
    assert.ok(summary.some((line) => line.text === washerState(state).values![state].description));
    assert.ok(summary.every((line) => !line.text.startsWith('预计')));
    if (state !== 2) assert.ok(summary.every((line) => !line.text.startsWith('剩余')));
  }
});

test('stale, offline, expired or untimed work readings never create a false finish estimate', () => {
  for (const extra of [
    { status: 'stale' as const },
    { updatedAt: now - ENVIRONMENT_GAP_MS - 1 },
    { updatedAt: undefined },
    { updatedAt: now + 1 },
    { status: 'unavailable' as const },
  ]) {
    const summary = deviceSummary(device('washer', [remaining(49, extra), washerState()]), now);
    assert.ok(summary.every((line) => !line.text.startsWith('预计')));
    if (summary[0]?.text.startsWith('剩余')) assert.equal(summary[0].stale, true);
  }
  const offline = deviceSummary(
    device('washer', [remaining(), washerState()], { online: false }),
    now,
  );
  assert.ok(offline.every((line) => line.stale && !line.text.startsWith('预计')));
  const elapsed = deviceSummary(
    device('washer', [remaining(1, { updatedAt: now - 120_000 }), washerState()]),
    now,
  );
  assert.equal(elapsed[0].stale, true);
  assert.ok(elapsed.every((line) => !line.text.startsWith('预计')));
});

test('a powered-off washer clears the previous cycle remaining time', () => {
  assert.deepEqual(
    deviceSummary(
      device('washer', [
        remaining(49, { status: 'stale' }),
        remaining(undefined, { key: '3.4', status: 'unavailable' }),
        washerState(0),
      ]),
      now,
    ),
    [{ text: '关机', stale: false }],
  );
  assert.deepEqual(
    deviceSummary(
      device('washer', [
        property('on', false, '', { format: 'bool' }),
        washerState(3, { status: 'stale' }),
        remaining(49, { status: 'stale' }),
      ]),
      now,
    ),
    [{ text: '已关闭', stale: false }],
  );
});

test('fresh operation stage can replace a cached generic state but never a fresh off state', () => {
  const stage = property('run-status', 6, '', {
    key: '3.6',
    values: [{ value: 6, description: '主洗中' }],
  });
  const current = device('washer', [remaining(), washerState(0, { status: 'stale' }), stage]);
  assert.equal(deviceSummary(current, now)[1].text, '预计 12:49 结束');
  const off = deviceSummary(device('washer', [remaining(), washerState(0), stage]), now);
  assert.equal(off[0].text, '关机');
  assert.ok(off.every((line) => !line.text.startsWith('预计')));
});

test('reservation, configured wash time, missing units and invalid durations never act as work remaining', () => {
  for (const p of [
    property('reservation-left-time', 90, 'minutes'),
    property('wash-time-2', 20, 'minutes'),
    remaining(49, { unit: '' }),
    remaining(49, { unit: 'none' }),
    remaining(49, { access: ['write'] }),
    remaining(49, { format: 'bool' }),
    remaining(49, { values: [{ value: 49, description: '快速' }] }),
    remaining(-1),
    remaining(1500),
    remaining('49'),
    remaining(NaN),
  ])
    assert.deepEqual(deviceSummary(device('washer', [p, washerState()]), now), [
      { text: '工作中', stale: false },
    ]);
  assert.deepEqual(
    deviceSummary(device('washer', [remaining(30, { unit: 'seconds' }), washerState()]), now)[0],
    {
      text: '剩余 30 秒',
      stale: false,
    },
  );
  assert.deepEqual(deviceSummary(device('washer', [remaining(0), washerState()]), now), [
    { text: '剩余 0 分钟', stale: false },
    { text: '工作中', stale: false },
  ]);
  assert.deepEqual(deviceSummary(device('washer', [remaining(), washerState()]), NaN), []);
});
