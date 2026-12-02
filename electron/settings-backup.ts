import { open } from 'node:fs/promises';
import type { Settings } from '../shared/types';
import { validateSettings } from './validation';

const FORMAT = 'MiHome-Windows-settings';
export const MAX_SETTINGS_BACKUP_BYTES = 8 * 1024 * 1024;

export function createSettingsBackup(settings: Settings) {
  return { format: FORMAT, version: 2, settings: validateSettings(settings) };
}

export function parseSettingsBackup(raw: unknown): Settings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('备份格式不支持');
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
    throw new Error('备份格式不支持');
  return validateSettings(settings);
}

export async function readSettingsBackupFile(path: string): Promise<unknown> {
  const file = await open(path, 'r');
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > MAX_SETTINGS_BACKUP_BYTES)
      throw new Error('设置备份文件无效或过大');
    const bytes = await file.readFile();
    if (bytes.length > MAX_SETTINGS_BACKUP_BYTES) throw new Error('设置备份文件过大');
    return JSON.parse(bytes.toString('utf8'));
  } finally {
    await file.close();
  }
}
