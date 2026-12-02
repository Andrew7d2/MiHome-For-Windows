import test from 'node:test';
import assert from 'node:assert/strict';
import { deviceIconUrl } from '../shared/device-icon';
import { normalizeDevices } from '../electron/protocol';
import { specStatusText } from '../shared/spec-status';
import type { CloudHome } from '../electron/protocol';

test('device artwork accepts Xiaomi public HTTPS images and upgrades legacy HTTP URLs', () => {
  assert.equal(
    deviceIconUrl('http://cdn.cnbj1.fds.api.mi-img.com/miot/icon.png#preview'),
    'https://cdn.cnbj1.fds.api.mi-img.com/miot/icon.png',
  );
  assert.equal(
    deviceIconUrl('https://cdn.mi.com/device/icon.png?width=128'),
    'https://cdn.mi.com/device/icon.png?width=128',
  );
  assert.equal(
    deviceIconUrl('https://xiaomi.com/device/icon.webp'),
    'https://xiaomi.com/device/icon.webp',
  );
});

test('device artwork rejects executable, local, credential-bearing and lookalike URLs', () => {
  for (const source of [
    undefined,
    null,
    12,
    '',
    'not-a-url',
    'data:image/png;base64,AAAA',
    'javascript:alert(1)',
    'file:///C:/private/icon.png',
    'https://127.0.0.1/icon.png',
    'https://192.168.1.5/icon.png',
    'https://mi-img.com.evil.invalid/icon.png',
    'https://evilmi-img.com/icon.png',
    'https://user:password@cdn.mi-img.com/icon.png',
    'https://user@cdn.mi.com/icon.png',
    'https://cdn.mi-img.com:8443/icon.png',
    'https://cdn.mi-img.com/white space.png',
    'https://cdn.mi-img.com/line\nfeed.png',
    'https://cdn.mi-img.com\\@evil.invalid/icon.png',
    'https://cdn.mi-img.com/' + 'a'.repeat(2048),
  ])
    assert.equal(deviceIconUrl(source), undefined, String(source).slice(0, 100));
});

test('device catalogue exposes validated public artwork without copying credentials or raw vendor metadata', () => {
  const home: CloudHome = {
    id: 'home-1',
    name: '测试家庭',
    uid: 'fixture',
    dids: ['device-1'],
    rooms: [{ id: 'room-1', name: '卧室', dids: ['device-1'] }],
  };
  const result = normalizeDevices(
    [
      {
        did: 'device-1',
        name: '测试设备',
        model: 'fixture.device.v1',
        isOnline: true,
        icon: 'http://cdn.mi-img.com/device/icon.png',
        token: 'must-stay-main',
        serviceToken: 'private-token',
        password: 'private-password',
        localip: '192.168.1.77',
        mac: '00:11:22:33:44:55',
        extra: { secret: 'private-extra' },
      },
    ],
    home,
  )[0];
  assert.equal(result.icon, 'https://cdn.mi-img.com/device/icon.png');
  assert.equal(result.homeId, home.id);
  assert.equal(result.roomName, '卧室');
  assert.doesNotMatch(
    JSON.stringify(result),
    /must-stay-main|private-|192\.168|00:11:22|localip|serviceToken|password/,
  );
  const missing = normalizeDevices(
    [
      {
        did: 'device-2',
        model: 'fixture.other.v1',
        icon: 'https://user:password@cdn.mi.com/icon.png',
      },
    ],
    home,
  )[0];
  assert.equal(missing.icon, undefined);
  assert.equal(Object.hasOwn(missing, 'icon'), false);
});

test('specification statuses distinguish unsupported, transient, malformed, login and empty declarations', () => {
  const messages = [undefined, 'unsupported', 'temporary', 'invalid', 'auth', 'empty'].map(
    (issue) => specStatusText(issue as Parameters<typeof specStatusText>[0]),
  );
  assert.equal(new Set(messages).size, messages.length);
  assert.match(specStatusText('unsupported'), /暂无公开/);
  assert.match(specStatusText('temporary'), /网络|稍后/);
  assert.match(specStatusText('invalid'), /规格异常/);
  assert.match(specStatusText('auth'), /登录|账号/);
  assert.match(specStatusText('empty'), /未提供.*控制或读数/);
  assert.ok(messages.every((message) => message.length < 100 && /[\u3400-\u9fff]/.test(message)));
});
