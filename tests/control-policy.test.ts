import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  canEditProperty,
  isMaintenanceReset,
  isReadOnlyAction,
  isPrimaryAction,
  isPrimaryControl,
  isReadOnlyTelemetry,
  supportsSlider,
} from '../shared/control-policy';
import { demoSnapshot } from '../shared/demo';
import type { ActionView, PropertyView } from '../shared/types';
import { HomeService } from '../electron/service';
import { Store } from '../electron/store';
import { DeviceControls } from '../src/components/DeviceControls';
import { PropertyEditor } from '../src/components/PropertyEditor';
import { SpeakerControls } from '../src/components/SpeakerControls';

function property(name: string, overrides: Partial<PropertyView> = {}): PropertyView {
  return {
    key: '2.1',
    siid: 2,
    piid: 1,
    name,
    description: name,
    format: 'uint8',
    range: [0, 100, 1],
    access: ['read', 'write'],
    status: 'ok',
    value: 50,
    ...overrides,
  };
}

test('Measured consumable lifetimes and battery state stay read-only despite cloud write flags', () => {
  for (const name of [
    'filter-life-level',
    'filter-left-time',
    'filter-used-time',
    'brush-life-level',
    'side-brush-used-time',
    'brush-work-time',
    'mop-remaining-life',
    'battery-level',
    'battery-voltage',
    'charging-state',
    'filter-reset',
  ]) {
    const p = property(name);
    assert.ok(isReadOnlyTelemetry(p), name);
    assert.equal(canEditProperty(p), false, name);
    const html = renderToStaticMarkup(
      createElement(PropertyEditor, { property: p, disabled: false, onSave: async () => true }),
    );
    assert.match(html, /只读/);
    assert.doesNotMatch(html, /<(input|button|select)\b/);
  }
  assert.ok(canEditProperty(property('brightness')));
  assert.ok(canEditProperty(property('fan-level')));
  assert.ok(canEditProperty(property('mop-wash-time', { description: '拖布清洗时长' })));
  assert.ok(canEditProperty(property('filter-cleaning-duration', { description: '滤网清洗时长' })));
});

test('Daily switches remain clickable and only bounded continuous controls receive sliders', () => {
  const p = property('on', { format: 'bool', value: true, range: undefined });
  assert.ok(isPrimaryControl(p));
  const html = renderToStaticMarkup(
    createElement(PropertyEditor, { property: p, disabled: false, onSave: async () => true }),
  );
  assert.match(html, /role="switch"/);
  assert.match(html, /aria-checked="true"/);
  assert.ok(supportsSlider(property('brightness', { range: [1, 65535, 1] })));
  assert.ok(supportsSlider(property('color-temperature', { range: [2700, 6500, 100] })));
  for (const p of [
    property('bright-scene', { format: 'int32', range: [-2147483648, 2147483647, 1] }),
    property('ct-scene', { format: 'int32', range: [-2147483648, 2147483647, 1] }),
    property('brightness', { range: [0, Infinity, 1] }),
    property('brightness', { range: [0, 100, -1] }),
    property('filter-life-level'),
  ]) {
    assert.equal(supportsSlider(p), false);
  }
  const scene = property('bright-scene', {
    format: 'int32',
    range: [-2147483648, 2147483647, 1],
  });
  const sceneHtml = renderToStaticMarkup(
    createElement(PropertyEditor, { property: scene, disabled: false, onSave: async () => true }),
  );
  assert.match(sceneHtml, /type="number"/);
  assert.doesNotMatch(sceneHtml, /type="range"/);
});

test('Uncommon controls and readouts are inside the initially closed Other Functions menu', () => {
  const device = demoSnapshot().devices[0];
  device.properties.push(
    property('bright-scene', { key: '2.4', piid: 4, range: [-2147483648, 2147483647, 1] }),
    property('filter-life-level', { key: '4.1', siid: 4, description: '滤芯寿命' }),
  );
  device.actions = [
    { siid: 4, aiid: 1, name: 'reset-filter-life', description: '重置滤芯寿命', in: [], out: [] },
    { siid: 7, aiid: 1, name: 'debug', description: '设备诊断', in: [], out: [] },
  ];
  const html = renderToStaticMarkup(
    createElement(DeviceControls, {
      device,
      loading: false,
      busy: false,
      mode: 'demo',
      onRefresh() {},
      onWrite: async () => true,
      onAction() {},
      onWasher() {},
      async onVoice() {
        return true;
      },
      controlOrder: [],
      onControlOrder() {},
    }),
  );
  const details = html.indexOf('<details');
  assert.ok(details > 0);
  assert.match(html.slice(details), /其他功能/);
  assert.doesNotMatch(html.match(/<details[^>]*>/)![0], /\bopen\b/);
  assert.doesNotMatch(html.slice(0, details), /bright-scene|滤芯寿命|设备诊断/);
  assert.match(html.slice(details), /bright-scene/);
  assert.match(html.slice(details), /滤芯寿命.*?只读/);
  assert.match(html.slice(details), /设备诊断/);
  assert.doesNotMatch(html, /重置滤芯寿命/);
});

test('The service blocks telemetry writes and maintenance reset actions before any cloud operation', async () => {
  const service = new HomeService(
    new Store('unused-control-policy-fixture'),
    () => {},
    async () => {},
  );
  service.snapshot = demoSnapshot();
  const device = service.snapshot.devices[0];
  const p = property('filter-life-level', { key: '4.1', siid: 4 });
  device.properties.push(p);
  device.actions.push({
    siid: 4,
    aiid: 1,
    name: 'reset',
    description: '重置',
    in: [],
    out: [],
  });
  device.actions.push({
    siid: 4,
    aiid: 2,
    name: 'configure',
    description: '配置',
    in: [1],
    out: [],
  });
  for (const mode of ['demo', 'live'] as const) {
    service.snapshot.mode = mode;
    await assert.rejects(
      service.setProperty({ did: device.did, siid: p.siid, piid: p.piid, value: 100 }),
      /只读/,
    );
    await assert.rejects(service.invokeAction(device.did, 4, 1, []), /只读/);
    await assert.rejects(service.invokeAction(device.did, 4, 2, [100]), /只读/);
    assert.ok(isReadOnlyAction(device.actions.at(-1)!, device.properties));
    assert.equal(p.value, 50);
  }
  service.snapshot.mode = 'demo';
  const updated = await service.setProperty({ did: device.did, siid: 2, piid: 1, value: false });
  assert.equal(updated.properties[0].value, false);
  const previousLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  try {
    Object.defineProperty(globalThis, 'location', {
      value: { search: '?demo=1' },
      configurable: true,
    });
    Object.defineProperty(globalThis, 'window', { value: {}, configurable: true });
    const { browserBridge } = await import('../src/bridge');
    await browserBridge.setDemo(true);
    const preview = await browserBridge.bootstrap();
    const purifier = preview.devices.find((d) => d.kind === 'purifier')!;
    const lifetime = purifier.properties.find((p) => p.name === 'filter-life-level')!;
    await assert.rejects(
      browserBridge.setProperty({
        did: purifier.did,
        siid: lifetime.siid,
        piid: lifetime.piid,
        value: 100,
      }),
      /只读/,
    );
    assert.equal(
      (await browserBridge.getDevice(purifier.did)).properties.find((p) => p.key === lifetime.key)!
        .value,
      lifetime.value,
    );
  } finally {
    if (previousLocation) Object.defineProperty(globalThis, 'location', previousLocation);
    else Reflect.deleteProperty(globalThis, 'location');
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('Speaker playback controls expose only declared parameter-free actions alongside text instructions', () => {
  const device = demoSnapshot().devices.find((d) => d.kind === 'speaker')!;
  const action: ActionView = {
    siid: 3,
    aiid: 1,
    name: 'play',
    description: '播放',
    in: [],
    out: [],
  };
  assert.ok(isPrimaryAction('speaker', action));
  assert.equal(isPrimaryAction('speaker', { ...action, in: [1] }), false);
  assert.ok(isMaintenanceReset({ ...action, name: 'filter-reset', description: '重置滤芯' }));
  const html = renderToStaticMarkup(
    createElement(SpeakerControls, {
      device,
      disabled: false,
      onAction() {},
      async onVoice() {
        return true;
      },
    }),
  );
  assert.match(html, />播放</);
  assert.match(html, />暂停</);
  assert.doesNotMatch(html, /<textarea/);
  assert.match(html, /当前型号不提供文字指令/);
  assert.doesNotMatch(html, /下一首|上一首/);
  device.actions.push({ ...action, siid: 5, name: 'execute-text-directive', in: [1] });
  const textHtml = renderToStaticMarkup(
    createElement(SpeakerControls, {
      device,
      disabled: false,
      onAction() {},
      async onVoice() {
        return true;
      },
    }),
  );
  assert.match(textHtml, /音箱文字指令/);
});
