import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { encodeIcon, ICON_SIZES, renderIcon } from '../scripts/build-icons.mjs';
const source = PNG.sync.read(await readFile('assets/icon.png'));

test('Brand icon retains its silhouette and clean alpha edges at every Windows DPI size', () => {
  for (const size of ICON_SIZES) {
    const image = renderIcon(source, size);
    assert.equal(image.data[3], 0, `transparent corner at ${size}px`);
    let edges = 0,
      opaque = 0;
    for (let at = 3; at < image.data.length; at += 4) {
      if (image.data[at] === 255) opaque++;
      else if (image.data[at] > 0) edges++;
    }
    assert.ok(opaque > 0, 'opaque artwork remains visible');
    assert.ok(edges > 0, `antialiased edges at ${size}px`);
  }

  const native = renderIcon(source, source.width).data;
  for (let at = 0; at < native.length; at += 4) {
    assert.equal(native[at + 3], source.data[at + 3]);
    if (source.data[at + 3])
      assert.deepEqual(native.subarray(at, at + 4), source.data.subarray(at, at + 4));
  }
});

test('Windows ICO contains exact BGRA layers, transparency masks and all DPI sizes', () => {
  const ico = encodeIcon(source);
  assert.equal(ico.readUInt16LE(2), 1);
  assert.equal(ico.readUInt16LE(4), ICON_SIZES.length);
  for (let i = 0; i < ICON_SIZES.length; i++) {
    const at = 6 + i * 16;
    const size = ico[at] || 256;
    assert.equal(size, ICON_SIZES[i]);
    const length = ico.readUInt32LE(at + 8);
    const offset = ico.readUInt32LE(at + 12);
    const layer = ico.subarray(offset, offset + length);
    const expected = renderIcon(source, size);
    if (size === 256) {
      assert.deepEqual(PNG.sync.read(layer).data, expected.data);
      continue;
    }
    assert.equal(layer.readUInt32LE(0), 40);
    assert.equal(layer.readInt32LE(8), size * 2);
    const stride = Math.ceil(size / 32) * 4;
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const src = (y * size + x) * 4;
        const bmp = 40 + ((size - 1 - y) * size + x) * 4;
        assert.deepEqual(
          [layer[bmp + 2], layer[bmp + 1], layer[bmp], layer[bmp + 3]],
          [...expected.data.subarray(src, src + 4)],
        );
        const mask =
          layer[40 + size * size * 4 + (size - 1 - y) * stride + Math.floor(x / 8)] &
          (0x80 >> (x % 8));
        assert.equal(Boolean(mask), expected.data[src + 3] === 0);
      }
  }
});

test('Tray loads the versioned Windows ICO directly without raw-bitmap conversion', async () => {
  const main = await readFile('electron/main.ts', 'utf8');
  assert.ok(main.includes('new Tray(desktopIcon)'));
  assert.ok(!main.includes('createFromBitmap') && !main.includes('toBitmap'));
});
