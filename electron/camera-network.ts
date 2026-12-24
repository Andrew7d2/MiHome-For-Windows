import { UserVisibleError } from '../shared/errors';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { isIP } from 'node:net';
import type { NetworkInterfaceInfo } from 'node:os';

const number = (ip: string) =>
  ip.split('.').reduce((value, part) => (value * 256 + Number(part)) >>> 0, 0);

export function cameraOnLocalNetwork(
  ip: string,
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>,
): boolean {
  if (isIP(ip) !== 4) return false;
  const [a, b] = ip.split('.').map(Number);
  if (!(a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31))) return false;
  return Object.values(interfaces)
    .flat()
    .some(
      (entry) =>
        entry &&
        !entry.internal &&
        entry.family === 'IPv4' &&
        isIP(entry.netmask) === 4 &&
        number(entry.netmask) !== 0 &&
        (number(entry.address) & number(entry.netmask)) === (number(ip) & number(entry.netmask)),
    );
}

const execute = promisify(execFile);

export function createCameraNetworkSetup(script: string): () => Promise<void> {
  let pending: Promise<void> | undefined;
  return () => {
    pending ??= execute(
      path.win32.join(
        process.env.SystemRoot || 'C:\\Windows',
        'System32/WindowsPowerShell/v1.0/powershell.exe',
      ),
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
      { windowsHide: true, maxBuffer: 8192, timeout: 120_000 },
    ).then(
      () => {},
      (error: { code?: number }) => {
        pending = undefined;
        if (error.code === 20)
          throw new UserVisibleError('已取消网络授权，重新播放时可以再次允许。');
        if (error.code === 21)
          throw new UserVisibleError('摄像头网络规则已被修改，请检查 Windows 防火墙设置。');
        if (error.code === 22) throw new UserVisibleError('网络组件不完整，请重新安装应用。');
        throw new UserVisibleError('未能配置摄像头网络，请检查 Windows 防火墙设置后重试。');
      },
    );
    return pending;
  };
}
