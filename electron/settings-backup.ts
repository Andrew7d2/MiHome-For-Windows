import { UserVisibleError } from '../shared/errors';
import { open, link, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import type { Settings } from '../shared/types';
import { validateSettings } from './validation';

const FORMAT = 'MiHome-Windows-settings';
export const MAX_SETTINGS_BACKUP_BYTES = 8 * 1024 * 1024;

const execute = promisify(execFile);
let windowsSid: string | undefined;
async function protectWindowsFile(file: string) {
  if (process.platform !== 'win32') return;
  const system = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
  if (!windowsSid) {
    const { stdout } = await execute(
      path.join(system, 'whoami.exe'),
      ['/user', '/fo', 'csv', '/nh'],
      { windowsHide: true, timeout: 5000 },
    );
    windowsSid = stdout.match(/\bS-1-\d+(?:-\d+)+\b/)?.[0];
    if (!windowsSid) throw new UserVisibleError('无法确认备份文件的访问权限。');
  }
  await execute(
    path.join(system, 'icacls.exe'),
    [file, '/inheritance:r', '/grant:r', `*${windowsSid}:(F)`, '*S-1-5-18:(F)'],
    { windowsHide: true, timeout: 5000 },
  );
}

export async function writeSettingsBackupFile(file: string, document: unknown, exclusive = false) {
  const bytes = JSON.stringify(document, null, 2);
  if (Buffer.byteLength(bytes) > MAX_SETTINGS_BACKUP_BYTES)
    throw new UserVisibleError('设置备份文件过大');
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    const handle = await open(temporary, 'wx', 0o600);
    try {
      await protectWindowsFile(temporary);
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (exclusive) await link(temporary, file);
    else await rename(temporary, file);
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

export function createSettingsBackup(settings: Settings) {
  return { format: FORMAT, version: 2, settings: validateSettings(settings) };
}

export function parseSettingsBackup(raw: unknown): Settings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new UserVisibleError('备份格式不支持');
  const document = raw as Record<string, unknown>;
  const current = document.format === FORMAT && document.version === 2;
  const versionOne =
    typeof document.format === 'string' &&
    /^[A-Za-z][A-Za-z0-9-]{0,63}-settings-v1$/.test(document.format) &&
    (document.version === undefined || document.version === 1);
  const settings = document.settings;
  if (
    (!current && !versionOne) ||
    !settings ||
    typeof settings !== 'object' ||
    Array.isArray(settings) ||
    !(
      current
        ? ['refreshSeconds', 'electricityPrice', 'zoom', 'theme']
        : ['refreshSeconds', 'electricityPrice', 'zoom']
    ).every((key) => Object.hasOwn(settings, key))
  )
    throw new UserVisibleError('备份格式不支持');
  return validateSettings(settings);
}

export async function readSettingsBackupFile(path: string): Promise<unknown> {
  const file = await open(path, 'r');
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > MAX_SETTINGS_BACKUP_BYTES)
      throw new UserVisibleError('设置备份文件无效或过大');
    const bytes = await file.readFile();
    if (bytes.length > MAX_SETTINGS_BACKUP_BYTES) throw new UserVisibleError('设置备份文件过大');
    return JSON.parse(bytes.toString('utf8'));
  } finally {
    await file.close();
  }
}
