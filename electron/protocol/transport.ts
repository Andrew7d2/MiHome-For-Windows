// SPDX-License-Identifier: GPL-3.0-or-later
import { ProtocolError } from './types';

export type FetchLike = typeof globalThis.fetch;
export type JsonObject = Record<string, unknown>;
export function object(value: unknown): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new ProtocolError('云端返回数据格式异常。', 'response');
  return value as JsonObject;
}
export function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new ProtocolError('云端返回列表格式异常。', 'response');
  return value;
}
export function text(value: unknown, fallback = ''): string {
  return typeof value === 'string'
    ? value
    : typeof value === 'number' && Number.isFinite(value)
      ? String(value)
      : fallback;
}
export function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw.replace(/^&&&START&&&/, ''));
  } catch {
    throw new ProtocolError('云端返回数据无法解析。', 'response');
  }
}
export function cookieValue(value: string): string {
  if (/[;\r\n\x00-\x1f]/.test(value) || value.length > 8192)
    throw new ProtocolError('登录凭据无效，请重新登录。', 'auth');
  return value;
}
const LOGIN_HOSTS = new Set([
  'account.xiaomi.com',
  'api.mijia.tech',
  'sts.api.mijia.tech',
  'sts.api.io.mi.com',
  'api.io.mi.com',
]);
function isAccountHost(host: string): boolean {
  return (
    host === 'account.xiaomi.com' ||
    host === 'lp.account.xiaomi.com' ||
    /^c\d+\.(?:lp\.)?account\.xiaomi\.com$/.test(host)
  );
}
function isLoginHost(host: string): boolean {
  return LOGIN_HOSTS.has(host) || isAccountHost(host);
}
export function trustedLoginUrl(value: unknown, accountOnly = false): URL {
  if (typeof value !== 'string' || value.length > 8192 || /[\x00-\x20\\]/.test(value))
    throw new ProtocolError('登录服务返回的地址无效。', 'auth');
  let url: URL;
  try {
    url = new URL(value, 'https://account.xiaomi.com');
  } catch {
    throw new ProtocolError('登录服务返回的地址无效。', 'auth');
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    (url.port && url.port !== '443') ||
    !(accountOnly ? isAccountHost(url.hostname) : isLoginHost(url.hostname))
  ) {
    throw new ProtocolError('登录服务返回的地址无效。', 'auth');
  }
  return url;
}

/* 登录 Cookie 按域名和路径隔离。 */
export class LoginCookies {
  constructor(private extraDomains: readonly string[] = []) {}
  private cookies = new Map<
    string,
    { name: string; value: string; domain: string; path: string; hostOnly: boolean }
  >();
  set(name: string, value: string, domain = 'account.xiaomi.com') {
    this.cookies.set(`${domain}|/|${name}`, {
      name,
      value: cookieValue(value),
      domain,
      path: '/',
      hostOnly: true,
    });
  }
  absorb(response: Response, source: URL) {
    const headers = response.headers as Headers & { getSetCookie?: () => string[] };
    const values = headers.getSetCookie
      ? headers.getSetCookie()
      : (headers.get('set-cookie')?.split(/,(?=\s*[A-Za-z0-9_-]+=)/) ?? []);
    for (const header of values) {
      const [pair, ...attributes] = header.split(';');
      const equals = pair.indexOf('=');
      if (equals < 1) continue;
      const name = pair.slice(0, equals).trim();
      const value = pair.slice(equals + 1).trim();
      if (!/^[A-Za-z0-9_-]+$/.test(name)) continue;
      let domain = source.hostname,
        path = '/',
        hostOnly = true,
        remove = false;
      for (const attribute of attributes) {
        const [key, ...rest] = attribute.trim().split('=');
        const setting = rest.join('=');
        if (key.toLowerCase() === 'domain') {
          domain = setting.toLowerCase().replace(/^\./, '');
          hostOnly = false;
        }
        if (key.toLowerCase() === 'path' && setting.startsWith('/')) path = setting;
        if (key.toLowerCase() === 'max-age' && Number(setting) <= 0) remove = true;
      }
      if (source.hostname !== domain && !source.hostname.endsWith(`.${domain}`)) continue;
      if (
        !isLoginHost(domain) &&
        !['xiaomi.com', 'io.mi.com', 'mijia.tech', ...this.extraDomains].includes(domain)
      )
        continue;
      const id = `${domain}|${path}|${name}`;
      this.cookies.delete(id);
      if (!remove)
        this.cookies.set(id, { name, value: cookieValue(value), domain, path, hostOnly });
    }
  }
  header(url: URL): string {
    return [...this.cookies.values()]
      .filter(
        (c) =>
          (url.hostname === c.domain || (!c.hostOnly && url.hostname.endsWith(`.${c.domain}`))) &&
          (url.pathname === c.path ||
            (url.pathname.startsWith(c.path) &&
              (c.path.endsWith('/') || url.pathname[c.path.length] === '/'))),
      )
      .map((c) => `${c.name}=${c.value}`)
      .join('; ');
  }
  find(name: string): string | undefined {
    return [...this.cookies.values()].reverse().find((c) => c.name === name)?.value;
  }
  clear() {
    this.cookies.clear();
  }
}

export interface BufferedResponse {
  response: Response;
  body: string;
}
export async function boundedFetch(
  fetcher: FetchLike,
  url: URL | string,
  init: RequestInit = {},
  timeoutMs = 20000,
  maxBytes = 8 * 1024 * 1024,
): Promise<BufferedResponse> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, timeoutMs);
  init.signal?.addEventListener('abort', abort, { once: true });
  if (init.signal?.aborted) controller.abort();
  try {
    const response = await fetcher(url, { ...init, redirect: 'manual', signal: controller.signal });
    const declared = Number(response.headers.get('content-length'));
    if (declared > maxBytes) {
      await response.body?.cancel();
      throw new ProtocolError('云端响应内容过大。', 'response');
    }
    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    if (reader) {
      try {
        while (true) {
          const item = await reader.read();
          if (item.done) break;
          length += item.value.byteLength;
          if (length > maxBytes) {
            await reader.cancel();
            throw new ProtocolError('云端响应内容过大。', 'response');
          }
          chunks.push(item.value);
        }
      } finally {
        reader.releaseLock();
      }
    }
    return { response, body: Buffer.concat(chunks, length).toString('utf8') };
  } catch (error) {
    if (error instanceof ProtocolError) throw error;
    if (controller.signal.aborted)
      throw new ProtocolError(
        init.signal?.aborted ? '操作已取消。' : '连接小米服务超时，请稍后重试。',
        init.signal?.aborted ? 'cancelled' : 'timeout',
      );
    // 传输错误不暴露原始地址与凭据。
    throw new ProtocolError('暂时无法连接小米服务，请检查网络后重试。', 'network');
  } finally {
    clearTimeout(timer);
    init.signal?.removeEventListener('abort', abort);
  }
}
