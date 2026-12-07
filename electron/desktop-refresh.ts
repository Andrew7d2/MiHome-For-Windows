type Scope = readonly [mode: string, account: string | undefined, home: string, generation: number];

interface PollOptions {
  scope: () => Scope;
  online: () => boolean;
  refresh: () => Promise<unknown>;
  report: (error?: unknown) => void;
  now?: () => number;
}

/* Interface connectivity is a retry hint after an actual network failure. */
export class DesktopRefresh {
  private timer?: ReturnType<typeof setInterval>;
  private scope = '';
  private busy = false;
  private recoveryPending = false;
  private online?: boolean;
  private retryAfter = 0;
  private failures = 0;
  private interval = 0;
  private suspended = false;
  private stopped = false;

  constructor(private readonly options: PollOptions) {}

  configure(seconds: number): void {
    if (this.interval === seconds || this.stopped) return;
    this.interval = seconds;
    clearInterval(this.timer);
    this.timer = setInterval(() => void this.tick(), seconds * 1000);
    this.timer.unref();
  }

  suspend(): void {
    this.suspended = true;
  }

  resume(): void {
    this.suspended = false;
    this.recover();
  }

  observeNetwork(): void {
    const online = this.options.online();
    const recovered = this.online === false && online;
    this.online = online;
    if (recovered) this.recover();
  }

  private recover(): void {
    if (this.stopped || this.suspended || this.options.scope()[0] !== 'live') return;
    this.retryAfter = 0;
    this.failures = 0;
    if (this.busy) this.recoveryPending = true;
    else void this.tick();
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.timer);
  }

  async tick(): Promise<void> {
    if (this.busy || this.suspended || this.stopped) return;
    const scope = JSON.stringify(this.options.scope());
    const now = this.options.now ?? Date.now;
    const online = this.options.online();
    if (this.scope !== scope || (this.online === false && online)) {
      this.scope = scope;
      this.failures = 0;
      this.retryAfter = 0;
    }
    this.online = online;
    if (now() < this.retryAfter) return;
    this.busy = true;
    try {
      await this.options.refresh();
      if (this.stopped || JSON.stringify(this.options.scope()) !== scope) return;
      this.failures = 0;
      this.options.report();
    } catch (error) {
      if (this.stopped || JSON.stringify(this.options.scope()) !== scope) return;
      if (!this.options.online() && (error as { kind?: string })?.kind === 'network') {
        this.failures = Math.min(this.failures + 1, 4);
        this.retryAfter = now() + Math.min(120_000, 10_000 * 2 ** this.failures);
      } else {
        this.failures = 0;
        this.retryAfter = 0;
      }
      this.options.report(error);
    } finally {
      this.busy = false;
      if (this.recoveryPending) {
        this.recoveryPending = false;
        this.recover();
      }
    }
  }
}
