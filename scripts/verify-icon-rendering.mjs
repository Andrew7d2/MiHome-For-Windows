import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PNG } from 'pngjs';
import { renderIcon } from './build-icons.mjs';
const original = PNG.sync.read(await readFile('assets/icon.png'));
const native = PNG.sync.read(await readFile(process.argv[2]));
const sizes = [16, 20, 24, 32, 40, 48, 64, 96];
const backgrounds = [
  [255, 255, 255],
  [207, 229, 234],
  [24, 30, 37],
];
let checked = 0,
  maxError = 0;
for (let row = 0; row < backgrounds.length; row++)
  for (let i = 0; i < sizes.length; i++) {
    const size = sizes[i],
      expected = renderIcon(original, size);
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const src = (y * size + x) * 4,
          alpha = expected.data[src + 3] / 255;
        const target = ((y + 12 + row * 130) * native.width + x + 15 + i * 104) * 4;
        for (let c = 0; c < 3; c++) {
          const value = expected.data[src + c] * alpha + backgrounds[row][c] * (1 - alpha);
          const error = Math.abs(native.data[target + c] - value);
          maxError = Math.max(maxError, error);
          assert.ok(
            error <= 2,
            `Native alpha mismatch ${size}px (${x},${y}) channel ${c}: ${error}`,
          );
          checked++;
        }
      }
  }
console.log(
  JSON.stringify({
    nativeWindowsAlphaCompositing: true,
    sizes,
    backgrounds: backgrounds.length,
    channelsChecked: checked,
    maxChannelError: maxError,
  }),
);
