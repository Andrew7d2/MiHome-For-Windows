import { UserVisibleError } from '../shared/errors';
import { execFile } from 'node:child_process';
import { Agent, request } from 'node:http';
import { connect, type Socket } from 'node:net';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import path from 'node:path';

const execute = promisify(execFile);
const failure = () => new UserVisibleError('无法确认视频组件连接，请重试。');
const validId = (value: number) => Number.isSafeInteger(value) && value > 0;

interface CameraConnection {
  port: number;
  remotePort: number;
  state: string;
  pid: number;
}

export function parseCameraConnections(table: string): CameraConnection[] {
  const rows: CameraConnection[] = [];
  for (const line of table.split(/\r?\n/)) {
    const row =
      /^\s*TCP\s+127\.0\.0\.1:(\d+)\s+(127\.0\.0\.1|0\.0\.0\.0):(\d+)\s+(\S+)\s+(\d+)\s*$/i.exec(
        line,
      );
    if (!row) continue;
    const state = row[4].toUpperCase();
    if (state !== 'LISTENING' && state !== 'ESTABLISHED') continue;
    if (row[2] !== (state === 'LISTENING' ? '0.0.0.0' : '127.0.0.1')) continue;
    const port = Number(row[1]),
      remotePort = Number(row[3]),
      pid = Number(row[5]);
    if (
      !validId(port) ||
      port > 65535 ||
      !Number.isSafeInteger(remotePort) ||
      remotePort < 0 ||
      remotePort > 65535 ||
      !validId(pid)
    )
      throw failure();
    rows.push({ port, remotePort, state, pid });
  }
  return rows;
}

async function connections(signal: AbortSignal): Promise<CameraConnection[]> {
  signal.throwIfAborted();
  if (process.platform !== 'win32') throw failure();
  const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/netstat.exe');
  const { stdout } = await execute(executable, ['-ano', '-p', 'TCP'], {
    windowsHide: true,
    timeout: 5000,
    maxBuffer: 1024 * 1024,
    signal,
  });
  signal.throwIfAborted();
  return parseCameraConnections(stdout);
}

export async function cameraPort(pid: number, signal: AbortSignal): Promise<number> {
  if (!validId(pid)) throw failure();
  for (let attempt = 0; attempt < 40; attempt++) {
    const ports = [
      ...new Set(
        (await connections(signal))
          .filter((row) => row.pid === pid && row.state === 'LISTENING' && row.remotePort === 0)
          .map((row) => row.port),
      ),
    ];
    if (ports.length === 1 && ports[0] <= 65535) return ports[0];
    if (ports.length > 1) throw failure();
    await delay(100, undefined, { signal });
  }
  throw failure();
}

async function verifiedSocket(port: number, pid: number, signal: AbortSignal): Promise<Socket> {
  signal.throwIfAborted();
  const socket = connect({ host: '127.0.0.1', port, signal });
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('error', reject);
    });
    const owners = (await connections(signal))
      .filter(
        (row) =>
          row.state === 'ESTABLISHED' && row.port === port && row.remotePort === socket.localPort,
      )
      .map((row) => row.pid);
    signal.throwIfAborted();
    if (socket.destroyed || owners.length !== 1 || owners[0] !== pid) throw failure();
    return socket;
  } catch {
    socket.destroy();
    throw failure();
  }
}

// 每条连接验证服务端进程后，才允许发送认证和视频密钥。
export async function cameraRequest(
  port: number,
  pid: number,
  route: string,
  authorization: string,
  signal: AbortSignal,
  method = 'GET',
): Promise<Response> {
  if (!validId(pid) || !validId(port) || port > 65535) throw failure();
  const socket = await verifiedSocket(port, pid, signal);
  const agent = new Agent({ keepAlive: false });
  agent.createConnection = () => socket;
  return new Promise((resolve, reject) => {
    const outgoing = request(
      {
        host: '127.0.0.1',
        port,
        path: route,
        method,
        agent,
        signal,
        headers: { Authorization: authorization },
      },
      (incoming) => {
        const status = incoming.statusCode ?? 502;
        const headers = new Headers();
        for (const [key, value] of Object.entries(incoming.headers))
          if (value !== undefined)
            headers.set(key, Array.isArray(value) ? value.join(', ') : value);
        incoming.once('close', () => agent.destroy());
        const body = [204, 205, 304].includes(status)
          ? null
          : (Readable.toWeb(incoming) as ReadableStream<Uint8Array>);
        if (!body) incoming.resume();
        resolve(new Response(body, { status, headers }));
      },
    );
    outgoing.once('error', () => {
      agent.destroy();
      reject(failure());
    });
    outgoing.end();
  });
}
