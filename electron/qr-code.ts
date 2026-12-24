import { UserVisibleError } from '../shared/errors';
import qrcode from 'qrcode-generator';
import { PNG } from 'pngjs';

export const qrCode = {
  async toDataURL(text: string, options: { width: number; margin: number }): Promise<string> {
    const { width, margin } = options;
    if (
      typeof text !== 'string' ||
      !text ||
      Buffer.byteLength(text, 'utf8') > 2048 ||
      !Number.isInteger(width) ||
      width < 64 ||
      width > 2048 ||
      !Number.isInteger(margin) ||
      margin < 0 ||
      margin > 16
    )
      throw new UserVisibleError('二维码内容或尺寸无效');
    const matrix = qrcode(0, 'M');
    matrix.addData(Buffer.from(text, 'utf8').toString('latin1'), 'Byte');
    matrix.make();
    const size = matrix.getModuleCount();
    const quiet = Math.max(4, margin);
    const scale = Math.floor(width / (size + 2 * quiet));
    if (scale < 2) throw new UserVisibleError('二维码内容过长，请重新获取登录二维码');
    const start = Math.floor((width - size * scale) / 2);
    const image = new PNG({ width, height: width });
    image.data.fill(255);
    for (let row = 0; row < size; row++)
      for (let column = 0; column < size; column++) {
        if (!matrix.isDark(row, column)) continue;
        for (let y = start + row * scale; y < start + (row + 1) * scale; y++)
          for (let x = start + column * scale; x < start + (column + 1) * scale; x++) {
            const at = (y * width + x) * 4;
            image.data[at] = image.data[at + 1] = image.data[at + 2] = 0;
          }
      }
    return 'data:image/png;base64,' + PNG.sync.write(image).toString('base64');
  },
};
