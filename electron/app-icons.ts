import path from 'node:path';
import { readdir } from 'node:fs/promises';
import type { ShortcutDetails } from 'electron';
import { APP_VERSION } from '../shared/version';

export const APP_ID = 'MiHome.Windows.Desktop';
export const APP_ICON_FILE = `app-icon-${APP_VERSION}.ico`;

export function desktopIconPath(packaged: boolean, resources: string, build: string): string {
  return path.join(packaged ? resources : build, APP_ICON_FILE);
}

export function targetsExecutable(shortcut: string, executable: string): boolean {
  if (!path.win32.isAbsolute(shortcut) || !path.win32.isAbsolute(executable)) return false;
  return (
    path.win32.normalize(shortcut).toLowerCase() === path.win32.normalize(executable).toLowerCase()
  );
}

interface ShortcutShell {
  readShortcutLink(file: string): ShortcutDetails;
  writeShortcutLink(file: string, operation: 'update', details: ShortcutDetails): boolean;
}

export async function refreshPinnedIcons(
  shell: ShortcutShell,
  directory: string,
  executable: string,
  icon: string,
): Promise<number> {
  let names: string[];
  try {
    names = await readdir(directory);
  } catch {
    return 0;
  }
  let changed = 0;
  for (const name of names.filter((name) => name.toLowerCase().endsWith('.lnk'))) {
    try {
      const file = path.join(directory, name);
      const details = shell.readShortcutLink(file);
      if (
        targetsExecutable(details.target, executable) &&
        (details.icon !== icon || details.iconIndex !== 0) &&
        shell.writeShortcutLink(file, 'update', { ...details, icon, iconIndex: 0 })
      )
        changed++;
    } catch {}
  }
  return changed;
}
