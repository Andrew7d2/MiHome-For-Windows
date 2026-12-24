import type { HomeMessage, Snapshot } from '../shared/types';

export class MessageNotificationPoller {
  private scope = '';
  private generation = 0;
  private nextAt = 0;
  private busy = false;
  private stopped = false;
  private scheduled = false;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly options: {
      snapshot: () => Snapshot;
      read: () => Promise<HomeMessage[]>;
      deliver: (snapshot: Snapshot, messages: HomeMessage[]) => void;
      now?: () => number;
    },
  ) {}

  stop(): void {
    this.stopped = true;
    this.generation++;
    clearTimeout(this.timer);
  }

  start(): void {
    this.scheduled = true;
    void this.tick();
  }

  private schedule(): void {
    clearTimeout(this.timer);
    if (this.scheduled && !this.stopped && this.scope && !this.busy)
      this.timer = setTimeout(
        () => void this.tick(),
        Math.max(0, this.nextAt - (this.options.now?.() ?? Date.now())),
      );
  }

  async tick(): Promise<void> {
    if (this.stopped) return;
    const snapshot = this.options.snapshot();
    const scope =
      snapshot.mode === 'live' &&
      snapshot.account?.id &&
      snapshot.homeId &&
      snapshot.settings.systemNotifications !== false
        ? JSON.stringify([snapshot.account.id, snapshot.homeId, snapshot.scopeGeneration])
        : '';
    if (scope !== this.scope) {
      this.scope = scope;
      this.generation++;
      this.nextAt = 0;
    }
    const now = () => this.options.now?.() ?? Date.now();
    if (!scope || this.busy || now() < this.nextAt) {
      this.schedule();
      return;
    }
    const generation = this.generation;
    this.busy = true;
    this.nextAt = now() + 10_000;
    try {
      const messages = await this.options.read();
      if (generation !== this.generation || this.stopped) return;
      if (messages.some((message) => message.category === '同步提示')) this.nextAt = now() + 60_000;
      this.options.deliver(this.options.snapshot(), messages);
    } catch {
      // 断网、登录失效或限流时退避，不让通知轮询持续冲击云端。
      if (generation === this.generation) this.nextAt = now() + 60_000;
    } finally {
      this.busy = false;
      this.schedule();
    }
  }
}
