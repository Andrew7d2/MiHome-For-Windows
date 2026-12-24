import type { BrowserWindow } from 'electron';
import { SNAPSHOT_UPDATE } from '../shared/ipc';
import type { FullSnapshot, SnapshotUpdate } from '../shared/snapshot-sync';

export class SnapshotWindows {
  private delivered = new WeakMap<BrowserWindow, number>();

  send(window: BrowserWindow | null, full: () => FullSnapshot, update?: SnapshotUpdate): void {
    if (
      !window ||
      window.isDestroyed() ||
      window.webContents.isDestroyed() ||
      !window.isVisible() ||
      window.isMinimized()
    )
      return;
    const last = this.delivered.get(window);
    const frame = update?.kind === 'patch' && update.from !== last ? full() : (update ?? full());
    if (last === frame.revision) return;
    window.webContents.send(SNAPSHOT_UPDATE, frame);
    this.delivered.set(window, frame.revision);
  }
}
