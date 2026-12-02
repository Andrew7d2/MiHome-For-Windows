import type { HomeActionShortcut } from '../shared/home-actions';
interface ShortcutPort {
  register(shortcut: string, callback: () => void): boolean;
  unregister(shortcut: string): void;
}
/* 仅替换本应用家庭快捷键，旧回调失效。 */
export class HomeShortcutRegistry {
  private signature = '';
  private generation = 0;
  private registered: string[] = [];
  constructor(private port: ShortcutPort) {}
  update(
    scope: string,
    entries: HomeActionShortcut[],
    onInvoke: (entry: HomeActionShortcut) => void,
    onFailure: (shortcut: string) => void,
  ) {
    const signature = JSON.stringify([scope, entries]);
    if (signature === this.signature) return;
    this.signature = signature;
    const generation = ++this.generation;
    for (const key of this.registered) this.port.unregister(key);
    this.registered = [];
    for (const raw of entries) {
      if (!raw.shortcut) continue;
      const entry = { ...raw };
      try {
        if (
          this.port.register(entry.shortcut, () => {
            if (this.generation === generation) onInvoke(entry);
          })
        )
          this.registered.push(entry.shortcut);
        else onFailure(entry.shortcut);
      } catch {
        onFailure(entry.shortcut);
      }
    }
  }
}
