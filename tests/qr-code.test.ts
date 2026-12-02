import assert from 'node:assert/strict';
import test from 'node:test';
import jsQR from 'jsqr';
import { PNG } from 'pngjs';
import { qrCode } from '../electron/qr-code';

test('login QR images decode to the exact UTF-8 URL with a complete quiet zone', async () => {
  for (const text of [
    'https://account.xiaomi.com/pass/qr/login?ticket=offline-123',
    'https://account.xiaomi.com/pass/qr/login?ticket=中文&value=+/=%25',
    'https://account.xiaomi.com/pass/qr/login?ticket=' + 'a'.repeat(1000),
  ]) {
    const image = await qrCode.toDataURL(text, { width: 264, margin: 4 });
    assert.ok(image.startsWith('data:image/png;base64,'));
    const decoded = PNG.sync.read(Buffer.from(image.split(',')[1], 'base64'));
    assert.equal(decoded.width, 264);
    assert.equal(decoded.height, 264);
    assert.equal(
      jsQR(new Uint8ClampedArray(decoded.data), decoded.width, decoded.height)?.data,
      text,
    );
    for (let x = 0; x < decoded.width; x++)
      assert.deepEqual([...decoded.data.subarray(x * 4, x * 4 + 4)], [255, 255, 255, 255]);
  }
});

test('QR encoding rejects unsafe dimensions and unscannable payloads', async () => {
  for (const [text, options] of [
    ['', { width: 264, margin: 4 }],
    ['a'.repeat(3000), { width: 264, margin: 4 }],
    ['url', { width: 0, margin: 4 }],
    ['url', { width: 4097, margin: 4 }],
    ['url', { width: 264, margin: -1 }],
    ['url', { width: 264, margin: 100 }],
  ] as const)
    await assert.rejects(qrCode.toDataURL(text, options));
});
