import type { Settings } from '../shared/types';

/* 静默启动时隐藏所有窗口。 */
export function startupVisibility(
  settings: Pick<Settings, 'silentStart'>,
  args: readonly string[],
): { main: boolean; trayPanel: boolean } {
  const hidden = settings.silentStart || args.includes('--start-minimized');
  return { main: !hidden, trayPanel: !hidden && args.includes('--tray') };
}
