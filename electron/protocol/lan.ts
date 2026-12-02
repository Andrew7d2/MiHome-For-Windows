// SPDX-License-Identifier: GPL-3.0-or-later
/* 局域网传输仅限主进程，不广播。 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomInt,
  timingSafeEqual,
} from 'node:crypto';
import { createSocket, type RemoteInfo, type Socket } from 'node:dgram';
import { isIP } from 'node:net';
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';
import { performance } from 'node:perf_hooks';
import { ProtocolError, type PropertyQuery } from './types';

const PORT = 54321;
const MAX_PACKET = 8192;
const MAX_DEVICES = 2048;
const MAX_QUEUE = 128;
const RETRY_AFTER = 30_000;
const UNSUPPORTED_RETRY = 10 * 60_000;
const LIST_LIFETIME = 2 * 60 * 60_000;
const HELLO = Buffer.from(
  '21310020ffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
  'hex',
);
const md5 = (...parts: Buffer[]) => createHash('md5').update(Buffer.concat(parts)).digest();
const ipv4 = (ip: string) => ip.split('.').reduce((n, part) => (n * 256 + Number(part)) >>> 0, 0);
const record = (input: unknown): Record<string, unknown> | undefined =>
  input !== null && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : undefined;

/* 仅连接直连私有子网中的设备地址。 */
export function lanLocalAddress(
  ip: string,
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): string | undefined {
  if (isIP(ip) !== 4) return;
  const [a, b] = ip.split('.').map(Number);
  if (!(a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168))) return;
  const target = ipv4(ip);
  for (const entry of Object.values(interfaces).flat()) {
    if (
      !entry ||
      entry.internal ||
      entry.family !== 'IPv4' ||
      isIP(entry.address) !== 4 ||
      isIP(entry.netmask) !== 4
    )
      continue;
    const mask = ipv4(entry.netmask);
    const host = ~mask >>> 0;

    if (!mask || host < 3 || ((host + 1) & host) !== 0) continue;
    const local = ipv4(entry.address);
    if (target === local || (local & mask) !== (target & mask)) continue;
    const hostPart = (target & host) >>> 0;
    if (hostPart === 0 || hostPart === host) continue;
    return entry.address;
  }
}

interface Device {
  did: string;
  homeId: string;
  ip: string;
  token: Buffer;
  expires: number;
  retryAfter: number;
}
interface Job {
  did: string;
  abort: AbortController;
  run: (signal: AbortSignal) => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  cleanup: () => void;
}

export interface MiotLanOptions {
  route?: (ip: string) => string | undefined;
  port?: number;
  timeoutMs?: number;
  clock?: () => number;
}
export type LanResult = { used: true; value: unknown } | { used: false };
const CLOUD: LanResult = { used: false };
class LanFailure extends Error {
  constructor(public readonly unsupported = false) {
    super('局域网请求未确认。');
  }
}
const cancelled = () => new ProtocolError('设备请求已取消。', 'cancelled');

/* 每次事务独立套接字，不重试写入。 */
export class MiotLan {
  private devices = new Map<string, Device>();
  private queue: Job[] = [];
  private running = new Set<Job>();
  private closed = false;
  private readonly route: (ip: string) => string | undefined;
  private readonly port: number;
  private readonly timeout: number;
  private readonly clock: () => number;

  constructor(options: MiotLanOptions = {}) {
    this.route = options.route ?? lanLocalAddress;
    this.port = options.port ?? PORT;
    this.timeout = options.timeoutMs ?? 1200;
    this.clock = options.clock ?? (() => performance.now());
  }

  replaceHome(homeId: string, rows: unknown[]): void {
    if (this.closed) return;
    const next = new Map<string, Device>();
    const seen = new Set<string>();
    for (const raw of rows) {
      const row = record(raw);
      if (!row || typeof row.did !== 'string' || !/^[1-9][0-9]{0,19}$/.test(row.did)) continue;
      if (BigInt(row.did) > 0xffffffffffffffffn) continue;
      // 共享设备使用云端权限校验。
      if (row.owner) continue;
      if (
        typeof row.token !== 'string' ||
        !/^[0-9a-fA-F]{32}$/.test(row.token) ||
        /^(?:0{32}|f{32})$/i.test(row.token)
      )
        continue;
      if (typeof row.localip !== 'string' || isIP(row.localip) !== 4) continue;
      if (!(row.isOnline === true || row.isOnline === 1 || row.online === true || row.online === 1))
        continue;
      if (typeof row.model !== 'string' || /(?:^|\.)(?:camera|wifispeaker)\./.test(row.model))
        continue;
      // 重复设备标识拒绝控制。
      if (seen.has(row.did)) {
        const previous = next.get(row.did);

        if (previous && previous !== this.devices.get(row.did)) previous.token.fill(0);
        next.delete(row.did);
        continue;
      }
      seen.add(row.did);
      const old = this.devices.get(row.did);
      const token = Buffer.from(row.token, 'hex');
      if (old?.homeId === homeId && old.ip === row.localip && timingSafeEqual(old.token, token)) {
        token.fill(0);
        old.expires = this.clock() + LIST_LIFETIME;
        next.set(row.did, old);
      } else {
        next.set(row.did, {
          did: row.did,
          homeId,
          ip: row.localip,
          token,
          expires: this.clock() + LIST_LIFETIME,
          retryAfter: 0,
        });
      }
      if (next.size >= MAX_DEVICES) break;
    }
    for (const [did, device] of this.devices) {
      if (device.homeId !== homeId || next.get(did) === device) continue;
      this.devices.delete(did);
      this.invalidate(did);
      device.token.fill(0);
    }
    for (const [did, device] of next) {
      const old = this.devices.get(did);
      if (old && old !== device) {
        this.invalidate(did);
        old.token.fill(0);
      }
      this.devices.set(did, device);
    }
    while (this.devices.size > MAX_DEVICES) {
      const [did, device] = this.devices.entries().next().value!;
      this.devices.delete(did);
      this.invalidate(did);
      device.token.fill(0);
    }
  }

  reset(): void {
    for (const job of [...this.queue, ...this.running]) job.abort.abort();
    for (const device of this.devices.values()) device.token.fill(0);
    this.devices.clear();
  }
  /* 失去家庭权限时移除本地令牌。 */
  retainHomes(homeIds: string[]): void {
    const allowed = new Set(homeIds);
    for (const [did, device] of this.devices) {
      if (allowed.has(device.homeId)) continue;
      this.devices.delete(did);
      this.invalidate(did);
      device.token.fill(0);
    }
  }
  close(): void {
    this.closed = true;
    this.reset();
  }
  private invalidate(did: string): void {
    for (const job of [...this.queue, ...this.running]) if (job.did === did) job.abort.abort();
  }
  private candidate(did: string): Device | undefined {
    const device = this.devices.get(did);
    return !this.closed &&
      device &&
      device.expires > this.clock() &&
      device.retryAfter <= this.clock() &&
      this.route(device.ip)
      ? device
      : undefined;
  }
  private assertCurrent(device: Device, signal: AbortSignal): void {
    if (signal.aborted || this.closed || this.devices.get(device.did) !== device) throw cancelled();
    if (device.expires <= this.clock() || !this.route(device.ip)) throw new LanFailure();
  }
  private schedule<T>(
    did: string,
    signal: AbortSignal,
    run: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (signal.aborted || this.closed) return Promise.reject(cancelled());
    if (this.queue.length >= MAX_QUEUE) return Promise.reject(new LanFailure());
    return new Promise<T>((resolve, reject) => {
      const abort = new AbortController();
      const cancel = () => abort.abort();
      const job: Job = {
        did,
        abort,
        run,
        resolve: (value) => resolve(value as T),
        reject,
        cleanup: () => {
          clearTimeout(waitingTimer);
          signal.removeEventListener('abort', cancel);
        },
      };
      const waitingTimer = setTimeout(() => {
        const index = this.queue.indexOf(job);
        if (index >= 0) {
          this.queue.splice(index, 1);
          job.cleanup();
          reject(new LanFailure());
        }
      }, 5000);
      signal.addEventListener('abort', cancel, { once: true });
      abort.signal.addEventListener(
        'abort',
        () => {
          const index = this.queue.indexOf(job);
          if (index >= 0) {
            this.queue.splice(index, 1);
            job.cleanup();
            reject(cancelled());
          }
        },
        { once: true },
      );
      this.queue.push(job);
      this.drain();
    });
  }
  private drain(): void {
    while (this.running.size < 3) {
      const index = this.queue.findIndex(
        (job) => ![...this.running].some((active) => active.did === job.did),
      );
      if (index < 0) return;
      const [job] = this.queue.splice(index, 1);
      this.running.add(job);
      void job
        .run(job.abort.signal)
        .then(job.resolve, job.reject)
        .finally(() => {
          job.cleanup();
          this.running.delete(job);
          this.drain();
        });
    }
  }

  async read(queries: PropertyQuery[], signal: AbortSignal): Promise<LanResult> {
    const did = queries[0]?.did;
    if (!did || !queries.length || queries.length > 10 || queries.some((q) => q.did !== did))
      return CLOUD;
    const device = this.candidate(did);
    if (!device) return CLOUD;
    try {
      return await this.schedule(did, signal, async (abort) => {
        this.assertCurrent(device, abort);
        const value = await this.transaction(device, abort, async (rpc) => {
          const response = await rpc('get_properties', queries);
          if (!this.matchesProperties(response, queries)) throw new LanFailure();
          return response;
        });
        this.assertCurrent(device, abort);
        return { used: true, value } as const;
      });
    } catch (error) {
      if (signal.aborted || (error instanceof ProtocolError && error.kind === 'cancelled'))
        throw cancelled();
      device.retryAfter =
        this.clock() +
        (error instanceof LanFailure && error.unsupported ? UNSUPPORTED_RETRY : RETRY_AFTER);
      return CLOUD;
    }
  }

  async write(
    did: string,
    method: 'set_properties' | 'action',
    params: unknown,
    probe: PropertyQuery | undefined,
    signal: AbortSignal,
  ): Promise<LanResult> {
    const device = this.candidate(did);
    if (!device || !probe || probe.did !== did) return CLOUD;
    let dispatched = false;
    try {
      return await this.schedule(did, signal, async (abort) => {
        this.assertCurrent(device, abort);
        const value = await this.transaction(device, abort, async (rpc) => {
          // 写入前执行令牌认证的只读探测。
          const check = await rpc('get_properties', [probe]);
          if (!this.matchesProperties(check, [probe])) throw new LanFailure();
          this.assertCurrent(device, abort);
          return rpc(method, params, () => {
            dispatched = true;
          });
        });
        this.assertCurrent(device, abort);
        return { used: true, value } as const;
      });
    } catch (error) {
      if (signal.aborted || (error instanceof ProtocolError && error.kind === 'cancelled'))
        throw cancelled();
      device.retryAfter =
        this.clock() +
        (error instanceof LanFailure && error.unsupported ? UNSUPPORTED_RETRY : RETRY_AFTER);
      // 仅认证的“方法不存在”响应允许写入转云端。
      if (dispatched && !(error instanceof LanFailure && error.unsupported))
        throw new ProtocolError(
          '设备指令已发送，但结果尚未确认。请先刷新设备状态，再决定是否重试。',
          'response',
        );
      return CLOUD;
    }
  }
  private matchesProperties(result: unknown, queries: PropertyQuery[]): boolean {
    if (!Array.isArray(result) || result.length !== queries.length) return false;
    return queries.every(
      (query) =>
        result.filter((item) => {
          const row = record(item);
          return (
            row?.did === query.did &&
            row.siid === query.siid &&
            row.piid === query.piid &&
            row.code === 0 &&
            (typeof row.value === 'boolean' ||
              typeof row.value === 'string' ||
              (typeof row.value === 'number' && Number.isFinite(row.value)))
          );
        }).length === 1,
    );
  }

  private async transaction<T>(
    device: Device,
    signal: AbortSignal,
    run: (
      rpc: (method: string, params: unknown, beforeSend?: () => void) => Promise<unknown>,
    ) => Promise<T>,
  ): Promise<T> {
    this.assertCurrent(device, signal);
    const local = this.route(device.ip);
    if (!local) throw new LanFailure();
    const socket = createSocket('udp4');

    let failed = false;
    const socketError = () => {
      failed = true;
    };
    socket.on('error', socketError);
    try {
      await new Promise<void>((resolve, reject) => {
        const finish = (error?: unknown) => {
          clearTimeout(timer);
          signal.removeEventListener('abort', onAbort);
          socket.removeListener('error', onError);
          socket.removeListener('listening', onListen);
          error ? reject(error) : resolve();
        };
        const onAbort = () => finish(cancelled());
        const onError = () => finish(new LanFailure());
        const onListen = () => finish();
        const timer = setTimeout(() => finish(new LanFailure()), this.timeout);
        signal.addEventListener('abort', onAbort, { once: true });
        socket.once('error', onError);
        socket.once('listening', onListen);
        try {
          socket.bind(0, local);
        } catch {
          finish(new LanFailure());
        }
        if (signal.aborted) onAbort();
      });
      this.assertCurrent(device, signal);
      const hello = await this.exchange(socket, device, HELLO, signal, (packet) => {
        if (packet.length !== 32 || packet.readBigUInt64BE(4) !== BigInt(device.did)) return;
        const timestamp = packet.readUInt32BE(12);
        return timestamp > 0 && timestamp !== 0xffffffff ? timestamp : undefined;
      });
      const started = this.clock();
      const rpc = async (
        method: string,
        params: unknown,
        beforeSend?: () => void,
      ): Promise<unknown> => {
        this.assertCurrent(device, signal);
        if (failed) throw new LanFailure();
        const id = randomInt(1, 0x7fffffff);
        const timestamp = Math.floor(hello + (this.clock() - started) / 1000);
        if (timestamp < 0 || timestamp > 0xffffffff) throw new LanFailure();
        const key = md5(device.token),
          iv = md5(key, device.token);
        const cipher = createCipheriv('aes-128-cbc', key, iv);
        const plaintext = Buffer.from(JSON.stringify({ id, method, params }) + '\0');
        if (plaintext.length > MAX_PACKET - 48) throw new LanFailure();
        const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
        const packet = Buffer.alloc(32 + encrypted.length);
        packet.writeUInt16BE(0x2131, 0);
        packet.writeUInt16BE(packet.length, 2);
        packet.writeBigUInt64BE(BigInt(device.did), 4);
        packet.writeUInt32BE(timestamp, 12);
        encrypted.copy(packet, 32);
        md5(packet.subarray(0, 16), device.token, encrypted).copy(packet, 16);
        return this.exchange(
          socket,
          device,
          packet,
          signal,
          (reply) => {
            if (
              reply.length <= 32 ||
              (reply.length - 32) % 16 ||
              reply.readBigUInt64BE(4) !== BigInt(device.did)
            )
              return;
            const expected = md5(reply.subarray(0, 16), device.token, reply.subarray(32));
            if (!timingSafeEqual(expected, reply.subarray(16, 32))) return;
            if (Math.abs(reply.readUInt32BE(12) - (hello + (this.clock() - started) / 1000)) > 10)
              return;
            try {
              const decipher = createDecipheriv('aes-128-cbc', key, iv);
              const clear = Buffer.concat([decipher.update(reply.subarray(32)), decipher.final()]);
              const response = record(
                JSON.parse(
                  new TextDecoder('utf-8', { fatal: true }).decode(clear).replace(/\0+$/, ''),
                ),
              );
              if (!response || response.id !== id) return;
              const error = record(response.error);
              if (error) throw new LanFailure(error.code === -32601);
              if (!Object.hasOwn(response, 'result')) throw new LanFailure();
              return { result: response.result };
            } catch (error) {
              if (error instanceof LanFailure) throw error;
              return;
            }
          },
          beforeSend,
        ).then((value) => value.result);
      };
      return await run(rpc);
    } finally {
      try {
        socket.close();
      } catch {}
    }
  }

  private exchange<T>(
    socket: Socket,
    device: Device,
    packet: Buffer,
    signal: AbortSignal,
    parse: (reply: Buffer) => T | undefined,
    beforeSend?: () => void,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const finish = (error?: unknown, value?: T) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.removeListener('message', onMessage);
        socket.removeListener('error', onError);
        signal.removeEventListener('abort', onAbort);
        error ? reject(error) : resolve(value!);
      };
      const onMessage = (reply: Buffer, info: RemoteInfo) => {
        if (
          info.address !== device.ip ||
          info.port !== this.port ||
          reply.length < 32 ||
          reply.length > MAX_PACKET ||
          reply.readUInt16BE(0) !== 0x2131 ||
          reply.readUInt16BE(2) !== reply.length
        )
          return;
        try {
          const value = parse(reply);
          if (value !== undefined) finish(undefined, value);
        } catch (error) {
          finish(error);
        }
      };
      const onError = () => finish(new LanFailure());
      const onAbort = () => finish(cancelled());
      const timer = setTimeout(() => finish(new LanFailure()), this.timeout);
      socket.on('message', onMessage);
      socket.once('error', onError);
      signal.addEventListener('abort', onAbort, { once: true });
      try {
        this.assertCurrent(device, signal);
        beforeSend?.();
        // 进入系统发送前即标记写入已发出。
        socket.send(packet, this.port, device.ip, (error) => {
          if (error) finish(new LanFailure());
        });
      } catch (error) {
        finish(error);
      }
    });
  }
}
