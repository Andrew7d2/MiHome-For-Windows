/* 设备图标仅访问小米公开图片域名。 */
export function deviceIconUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2048 || /[\x00-\x20\\]/.test(value)) return;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port)
      return;
    if (
      !['mi-img.com', 'mi.com', 'xiaomi.com'].some(
        (host) => url.hostname === host || url.hostname.endsWith('.' + host),
      )
    )
      return;
    url.protocol = 'https:';
    url.hash = '';
    return url.href;
  } catch {
    return;
  }
}
