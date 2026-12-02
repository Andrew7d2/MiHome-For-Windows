import test from 'node:test';
import assert from 'node:assert/strict';
import { cameraOnLocalNetwork } from '../electron/camera-network';
import type { NetworkInterfaceInfo } from 'node:os';

const interfaces = {
  test: [
    {
      address: '192.168.10.20',
      netmask: '255.255.255.0',
      family: 'IPv4',
      internal: false,
      mac: '00:00:00:00:00:00',
      cidr: '192.168.10.20/24',
    } as NetworkInterfaceInfo,
  ],
};
test('camera local-route detection distinguishes the two homes without exposing addresses', () => {
  assert.equal(cameraOnLocalNetwork('192.168.10.2', interfaces), true);
  assert.equal(cameraOnLocalNetwork('192.168.20.2', interfaces), false);
  assert.equal(cameraOnLocalNetwork('10.1.2.3', interfaces), false);
  for (const ip of ['1.1.1.1', '127.0.0.1', '::1', 'not-an-address', '192.168.10.999'])
    assert.equal(cameraOnLocalNetwork(ip, interfaces), false);
  assert.equal(cameraOnLocalNetwork('192.168.10.2', {}), false);
  assert.equal(
    cameraOnLocalNetwork('192.168.10.2', { test: [{ ...interfaces.test[0], internal: true }] }),
    false,
  );
});
