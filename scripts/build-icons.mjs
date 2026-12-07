import { readFile, writeFile } from 'node:fs/promises';
import { PNG } from 'pngjs';
import { brandConfig } from './brand-config.cjs';

export const ICON_SIZES = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];

export function renderIcon(source, size) {
  const output = new PNG({ width: size, height: size });
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const x0 = (x * source.width) / size;
      const x1 = ((x + 1) * source.width) / size;
      const y0 = (y * source.height) / size;
      const y1 = ((y + 1) * source.height) / size;
      let alpha = 0;
      const color = [0, 0, 0];
      for (let sy = Math.floor(y0); sy < Math.ceil(y1); sy++)
        for (let sx = Math.floor(x0); sx < Math.ceil(x1); sx++) {
          const weight =
            (Math.min(x1, sx + 1) - Math.max(x0, sx)) * (Math.min(y1, sy + 1) - Math.max(y0, sy));
          const at = (sy * source.width + sx) * 4;
          const coverage = (source.data[at + 3] / 255) * weight;
          alpha += coverage;
          for (let c = 0; c < 3; c++) color[c] += source.data[at + c] * coverage;
        }
      const target = (y * size + x) * 4;
      for (let c = 0; c < 3; c++)
        output.data[target + c] = alpha ? Math.round(color[c] / alpha) : 0;
      output.data[target + 3] = Math.round((alpha / ((x1 - x0) * (y1 - y0))) * 255);
    }
  return output;
}

export function encodeBitmapIcon(image) {
  const size = image.width;
  const maskStride = Math.ceil(size / 32) * 4;
  const data = Buffer.alloc(40 + size * size * 4 + maskStride * size);
  data.writeUInt32LE(40, 0);
  data.writeInt32LE(size, 4);
  data.writeInt32LE(size * 2, 8);
  data.writeUInt16LE(1, 12);
  data.writeUInt16LE(32, 14);
  data.writeUInt32LE(size * size * 4, 20);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const at = (y * size + x) * 4;
      const out = 40 + ((size - 1 - y) * size + x) * 4;
      data[out] = image.data[at + 2];
      data[out + 1] = image.data[at + 1];
      data[out + 2] = image.data[at];
      data[out + 3] = image.data[at + 3];
      if (!image.data[at + 3])
        data[40 + size * size * 4 + (size - 1 - y) * maskStride + Math.floor(x / 8)] |=
          0x80 >> (x % 8);
    }
  return data;
}

export function encodeIcon(source) {
  const layers = ICON_SIZES.map((size) => {
    const image = renderIcon(source, size);
    return size === 256 ? PNG.sync.write(image) : encodeBitmapIcon(image);
  });
  const header = Buffer.alloc(6 + 16 * ICON_SIZES.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(ICON_SIZES.length, 4);
  let offset = header.length;
  ICON_SIZES.forEach((size, index) => {
    const at = 6 + index * 16;
    header[at] = size % 256;
    header[at + 1] = size % 256;
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(layers[index].length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += layers[index].length;
  });
  return Buffer.concat([header, ...layers]);
}

export async function buildIcons(version) {
  const brand = brandConfig();
  const original = await readFile(brand.png);
  const source = PNG.sync.read(original);
  await writeFile(`${brand.electron}/icon.png`, original);
  await writeFile(`${brand.electron}/app-icon-${version}.ico`, encodeIcon(source));
}
