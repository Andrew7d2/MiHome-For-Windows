import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { applyWasherDraftAndStart, type WasherTransaction } from '../electron/washer';
import type { Device } from '../shared/types';
import type { DeviceSpec, SpecProperty } from '../electron/protocol/types';

function property(
  name: string,
  siid: number,
  piid: number,
  format: string,
  access: string[],
  range?: number[],
  values?: number[],
): SpecProperty {
  return {
    key: `${siid}.${piid}`,
    name,
    siid,
    piid,
    format,
    access,
    range,
    description: name,
    service: siid === 2 ? 'washer' : 'custom',
    serviceDescription: '',
    values: values?.map((value) => ({ value, description: String(value) })),
  };
}

function fixture(): { device: Device; spec: DeviceSpec } {
  const spec: DeviceSpec = {
    model: 'mibx2.washer.t19',
    specType: 'urn:miot-spec-v2:device:washer:0000A01F:mibx2-t19:2',
    description: '米家波轮洗衣机',
    properties: [
      property('on', 2, 1, 'bool', ['read', 'write']),
      property('status', 2, 2, 'uint8', ['read'], undefined, [0, 1, 2, 3, 4, 5]),
      property(
        'mode',
        2,
        3,
        'uint8',
        ['read', 'write'],
        undefined,
        [1, 3, 5, 11, 7, 13, 4, 15, 6, 26, 42, 40, 74, 75, 69],
      ),
      property('rinsh-times', 2, 6, 'uint8', ['read', 'write'], [0, 4, 1]),
      property('target-water-level', 2, 11, 'uint8', ['read', 'write'], [1, 8, 1]),
      property('wash-time-2', 2, 18, 'uint8', ['read', 'write'], [0, 20, 1]),
      property('wash-level', 2, 19, 'uint8', ['read', 'write'], undefined, [1, 2, 3]),
      property('remote-controllable', 17, 1, 'bool', ['read']),
    ],
    actions: [
      {
        name: 'start-wash',
        siid: 2,
        aiid: 1,
        service: 'washer',
        serviceDescription: '',
        description: '开始洗涤',
        in: [],
        out: [],
      },
    ],
  };
  return {
    spec,
    device: {
      did: 'offline-washer',
      name: '洗衣机',
      model: spec.model,
      online: true,
      roomName: '阳台',
      kind: 'washer',
      properties: [],
      actions: [],
    },
  };
}
function fake(draft: Record<string, unknown> = { '2.3': 3 }) {
  const { device, spec } = fixture();
  const values: Record<string, unknown> = {
    '2.1': true,
    '2.2': 1,
    '2.3': 1,
    '2.6': 2,
    '2.11': 4,
    '2.18': 12,
    '2.19': 2,
    '17.1': true,
  };
  const writes: [string, unknown][] = [];
  const reads: string[][] = [];
  const actions: string[] = [];
  const options: WasherTransaction = {
    device,
    spec,
    draft,
    wait: async () => {},
    write: async (p, value) => {
      writes.push([p.key, value]);
      values[p.key] = value;
      if (p.key === '2.3') Object.assign(values, { '2.11': 4, '2.19': 2, '2.6': 2, '2.18': 12 });
      if (p.key === '2.1' && value === true) values['2.2'] = 1;
    },
    read: async (properties) => {
      reads.push(properties.map((p) => p.key));
      return Object.fromEntries(properties.map((p) => [p.key, values[p.key]]));
    },
    run: async (action) => {
      actions.push(action.name);
    },
  };
  return { options, values, writes, reads, actions };
}

test('overlapping transactions for the same device are rejected and release their guard', async () => {
  const f = fake();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const originalRead = f.options.read;
  f.options.read = async (properties) => {
    await gate;
    return originalRead(properties);
  };
  const first = applyWasherDraftAndStart(f.options);
  const second = applyWasherDraftAndStart(f.options).then(
    () => 'completed',
    () => 'busy',
  );
  let outcome: string;
  try {
    outcome = await Promise.race([
      second,
      new Promise<string>((resolve) => setTimeout(() => resolve('pending'), 30)),
    ]);
  } finally {
    release();
    await Promise.allSettled([first, second]);
  }
  assert.equal(outcome, 'busy');
  assert.equal(f.actions.length, 1);
  await applyWasherDraftAndStart(f.options);
  assert.equal(f.actions.length, 2);
});

test('mode reset settles before ordered explicit overrides and a single start', async () => {
  const f = fake({ '2.18': 0, '2.6': 0, '2.19': 3, '2.11': 8, '2.3': 3 });
  await applyWasherDraftAndStart(f.options);
  assert.deepEqual(f.writes, [
    ['2.3', 3],
    ['2.11', 8],
    ['2.19', 3],
    ['2.6', 0],
    ['2.18', 0],
  ]);
  assert.deepEqual(f.actions, ['start-wash']);
  assert.ok(
    f.reads.filter(
      (keys) => keys.includes('2.3') && keys.includes('2.11') && !keys.includes('17.1'),
    ).length >= 3,
  );
  assert.ok(f.reads.at(-1)!.includes('17.1') && f.reads.at(-1)!.includes('2.11'));
});

test('mode-only and omitted overrides are supported without fabricating parameter defaults', async () => {
  const f = fake({ '2.3': 3, '2.6': null });
  await applyWasherDraftAndStart(f.options);
  assert.deepEqual(f.writes, [['2.3', 3]]);
  assert.equal(f.values['2.6'], 2);
  assert.deepEqual(f.actions, ['start-wash']);
});

test('wrong models, missing safety metadata and fabricated IDs fail before IO', async () => {
  for (const change of [
    (f: ReturnType<typeof fake>) => {
      f.options.device.model = 'other.washer.example';
    },
    (f: ReturnType<typeof fake>) => {
      f.options.spec.properties = f.options.spec.properties.filter(
        (p) => p.name !== 'remote-controllable',
      );
    },
    (f: ReturnType<typeof fake>) => {
      const p = f.options.spec.properties.find((p) => p.name === 'mode')!;
      p.siid = 99;
      p.key = '99.3';
    },
    (f: ReturnType<typeof fake>) => {
      f.options.spec.actions[0].in = [3];
    },
  ]) {
    const f = fake();
    change(f);
    await assert.rejects(applyWasherDraftAndStart(f.options));
    assert.deepEqual(f.reads, []);
    assert.deepEqual(f.writes, []);
    assert.deepEqual(f.actions, []);
  }
});

test('invalid or forbidden mode-specific drafts fail before IO', async () => {
  for (const draft of [
    {},
    { '2.3': true },
    { '2.3': 999 },
    { '2.3': 3, '2.11': 0 },
    { '2.3': 3, '2.6': 5 },
    { '2.3': 3, '2.1': true },
    { '2.3': 11, '2.18': 20 },
    { '2.3': 7, '2.11': 8 },
    { '2.3': 6, '2.19': 3 },
  ]) {
    const f = fake(draft);
    await assert.rejects(applyWasherDraftAndStart(f.options));
    assert.deepEqual(f.reads, []);
    assert.deepEqual(f.writes, []);
    assert.deepEqual(f.actions, []);
  }
});

test('unknown, running, paused or remotely disabled washer never receives parameter writes', async () => {
  for (const [key, value] of [
    ['2.2', 2],
    ['2.2', 3],
    ['2.2', 4],
    ['2.2', 999],
    ['2.2', undefined],
    ['17.1', false],
    ['17.1', 'true'],
  ] as const) {
    const f = fake();
    f.values[key] = value;
    await assert.rejects(applyWasherDraftAndStart(f.options));
    assert.deepEqual(f.writes, []);
    assert.deepEqual(f.actions, []);
  }
});

test('off state is powered on with confirmation before mode', async () => {
  const f = fake();
  f.values['2.2'] = 0;
  f.values['2.1'] = false;
  await applyWasherDraftAndStart(f.options);
  assert.deepEqual(f.writes, [
    ['2.1', true],
    ['2.3', 3],
  ]);
  assert.deepEqual(f.actions, ['start-wash']);
});

test('asynchronous mode-default reset must settle for three consecutive observations', async () => {
  const f = fake({ '2.3': 3, '2.11': 7 });
  const original = f.options.read;
  let samples = 0;
  let overrideAt = 0;
  f.options.read = async (props) => {
    if (
      props.some((p) => p.key === '2.3') &&
      props.some((p) => p.key === '2.11') &&
      !props.some((p) => p.key === '17.1')
    ) {
      samples++;
      f.values['2.11'] = samples === 1 ? 8 : 4;
    }
    return original(props);
  };
  const write = f.options.write;
  f.options.write = async (p, value) => {
    if (p.key === '2.11') overrideAt = samples;
    await write(p, value);
  };
  await applyWasherDraftAndStart(f.options);
  assert.equal(overrideAt, 4);
  assert.deepEqual(f.actions, ['start-wash']);
});

test('unstable defaults never allow overrides or start', async () => {
  const f = fake({ '2.3': 3, '2.11': 7 });
  const original = f.options.read;
  let samples = 0;
  f.options.read = async (props) => {
    if (props.some((p) => p.key === '2.3') && props.some((p) => p.key === '2.11'))
      f.values['2.11'] = ++samples % 2 ? 4 : 5;
    return original(props);
  };
  await assert.rejects(applyWasherDraftAndStart(f.options), /尚未稳定/);
  assert.deepEqual(f.writes, [['2.3', 3]]);
  assert.deepEqual(f.actions, []);
});

test('readback mismatch aborts without repeated writes or start', async () => {
  const f = fake({ '2.3': 3, '2.11': 7 });
  const original = f.options.read;
  f.options.read = async (props) => {
    const values = await original(props);
    if (props.length === 1 && props[0].key === '2.11') values['2.11'] = 4;
    return values;
  };
  await assert.rejects(applyWasherDraftAndStart(f.options), /回读/);
  assert.deepEqual(f.writes, [
    ['2.3', 3],
    ['2.11', 7],
  ]);
  assert.deepEqual(f.actions, []);
});

test('late firmware overwrite is caught by final whole-group confirmation', async () => {
  const f = fake({ '2.3': 3, '2.11': 7, '2.19': 3 });
  const original = f.options.write;
  f.options.write = async (p, value) => {
    await original(p, value);
    if (p.key === '2.19') f.values['2.11'] = 4;
  };
  await assert.rejects(applyWasherDraftAndStart(f.options), /最终洗衣参数不一致/);
  assert.deepEqual(f.actions, []);
});

test('remote and state are checked again immediately before start', async () => {
  for (const mutation of [{ '17.1': false }, { '2.2': 3 }]) {
    const f = fake();
    const original = f.options.read;
    f.options.read = async (props) => {
      if (props.some((p) => p.key === '2.3') && props.some((p) => p.key === '17.1'))
        Object.assign(f.values, mutation);
      return original(props);
    };
    await assert.rejects(applyWasherDraftAndStart(f.options));
    assert.deepEqual(f.actions, []);
  }
});

test('scope cancellation stops a transaction after an applied mode without starting', async () => {
  const f = fake({ '2.3': 3, '2.11': 7 });
  let changed = false;
  const original = f.options.write;
  f.options.check = () => {
    if (changed) throw new Error('家庭已切换');
  };
  f.options.write = async (p, value) => {
    await original(p, value);
    changed = true;
  };
  await assert.rejects(applyWasherDraftAndStart(f.options), /家庭已切换/);
  assert.deepEqual(f.writes, [['2.3', 3]]);
  assert.deepEqual(f.actions, []);
});

test('hanging confirmation is bounded and start acknowledgement is never retried', async () => {
  const f = fake();
  f.options.timeoutMs = 10;
  f.options.read = () => new Promise(() => {});
  await assert.rejects(applyWasherDraftAndStart(f.options), /超时/);
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.actions, []);
  const start = fake();
  let attempts = 0;
  start.options.run = async () => {
    attempts++;
    throw new Error('lost acknowledgement');
  };
  await assert.rejects(applyWasherDraftAndStart(start.options));
  assert.equal(attempts, 1);
});

for (const stage of ['read', 'write', 'run'] as const) {
  for (const outcome of ['resolve', 'reject'] as const) {
    test(`timed-out ${stage} retains its guard until the request ${outcome}s`, async () => {
      const f = fake();
      f.options.timeoutMs = 30;
      let settle!: () => void;
      const gate = new Promise<never>((resolve, reject) => {
        settle = () =>
          outcome === 'resolve' ? resolve(undefined as never) : reject(new Error('late failure'));
      });
      const original = f.options[stage];
      Object.assign(f.options, { [stage]: () => gate });
      try {
        await assert.rejects(applyWasherDraftAndStart(f.options), /超时|未确认/);
        await assert.rejects(applyWasherDraftAndStart(f.options), /正在确认操作/);
        assert.equal(f.actions.length, 0);
      } finally {
        settle();
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      Object.assign(f.options, { [stage]: original });
      f.options.timeoutMs = 1000;
      await applyWasherDraftAndStart(f.options);
      assert.equal(f.actions.length, 1);
    });
  }
}
