import { UserVisibleError } from '../shared/errors';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { WindowsRule } from '../shared/automation';
import type { DailyTaskContext } from './daily-task-scheduler';
import type { Store } from './store';

const executeFile = promisify(execFile);
export async function windowsProcessNames(): Promise<Set<string>> {
  const executable = path.win32.join(
    process.env.SystemRoot ?? 'C:\\Windows',
    'System32',
    'tasklist.exe',
  );
  const { stdout } = await executeFile(executable, ['/fo', 'csv', '/nh'], {
    windowsHide: true,
    timeout: 3500,
    maxBuffer: 512 * 1024,
  });
  const rows = [...stdout.matchAll(/^"([^"]+)"\s*,\s*"(\d+)"\s*,\s*"[^"]*"\s*,\s*"(\d+)"/gm)];
  const session = rows.find((row) => Number(row[2]) === process.pid)?.[3];
  if (session === undefined) throw new UserVisibleError('无法读取当前 Windows 会话的进程列表');
  return new Set(rows.filter((row) => row[3] === session).map((row) => row[1].toLowerCase()));
}

interface Options {
  rules: () => WindowsRule[];
  processNames: () => Promise<Set<string>>;
  idle: () => number;
  store: Pick<Store, 'update'>;
  execute: (rule: WindowsRule, context: DailyTaskContext) => Promise<void>;
  notify: (rule: WindowsRule, completed: boolean) => void;
  now?: () => number;
}

export class WindowsAutomation {
  private levels = new Map<string, boolean>();
  private active?: AbortController;
  private suspended = false;
  private polling = false;
  private epoch = 0;
  private screenLocked?: boolean;
  private readonly now: () => number;

  constructor(private readonly options: Options) {
    this.now = options.now ?? Date.now;
  }

  reset(suspended = this.suspended) {
    this.suspended = suspended;
    this.epoch++;
    this.levels.clear();
    this.active?.abort();
  }

  async poll() {
    if (this.suspended || this.polling) return;
    const rules = this.options
      .rules()
      .filter((rule) => rule.trigger.kind === 'idle' || 'exe' in rule.trigger);
    if (!rules.length) {
      this.levels.clear();
      return;
    }
    this.polling = true;
    const epoch = this.epoch;
    const next = new Map<string, boolean>();
    try {
      const processes = rules.some((rule) => 'exe' in rule.trigger)
        ? await this.options.processNames()
        : new Set<string>();
      if (this.suspended || this.epoch !== epoch) return;
      const idle = this.options.idle();
      const due = rules.filter((rule) => {
        const trigger = rule.trigger;
        const level =
          trigger.kind === 'idle'
            ? idle >= trigger.seconds
            : 'exe' in trigger && processes.has(trigger.exe);
        const key = JSON.stringify([rule.accountId, rule.homeId, rule.id, trigger]);
        next.set(key, level);
        const prior = this.levels.get(key);
        return (
          prior !== undefined &&
          prior !== level &&
          (trigger.kind === 'process-exit' ? !level : level)
        );
      });
      this.levels = next;
      await this.run(due);
    } catch {
      // The next reliable process snapshot is a baseline, so a failed poll cannot invent exits.
      this.levels.clear();
    } finally {
      this.polling = false;
    }
  }

  signal(kind: 'login' | 'lock' | 'unlock' | 'resume') {
    if (kind === 'lock' || kind === 'unlock') {
      const locked = kind === 'lock';
      if (this.screenLocked === locked) return Promise.resolve();
      this.screenLocked = locked;
    }
    return this.run(this.options.rules().filter((rule) => rule.trigger.kind === kind));
  }

  private async run(rules: WindowsRule[]) {
    if (this.suspended || this.active || !rules.length) return;
    const controller = new AbortController();
    this.active = controller;
    const at = this.now();
    try {
      for (const rule of rules) {
        const signature = JSON.stringify(rule);
        const current = () => {
          if (
            controller.signal.aborted ||
            this.now() < at ||
            this.now() - at > 60_000 ||
            !this.options
              .rules()
              .some(
                (value) =>
                  value.id === rule.id &&
                  value.accountId === rule.accountId &&
                  value.homeId === rule.homeId &&
                  JSON.stringify(value) === signature,
              )
          )
            throw new UserVisibleError('自动化条件或作用域已变化');
        };
        try {
          current();
          const key = createHash('sha256')
            .update(JSON.stringify([rule.accountId, rule.homeId, rule.id]))
            .digest('hex');
          let claimed = false;
          await this.options.store.update<Record<string, number>>(
            'windows-rule-receipts.json',
            {},
            (prior) => {
              const rows = Object.entries(prior);
              if (
                !prior ||
                typeof prior !== 'object' ||
                Array.isArray(prior) ||
                rows.length > 2000 ||
                rows.some(
                  ([id, time]) =>
                    !/^[a-f\d]{64}$/.test(id) || !Number.isSafeInteger(time) || time < 0,
                )
              )
                throw new UserVisibleError('自动化执行记录无效');
              current();
              if (prior[key] !== undefined && at - prior[key] < rule.cooldown * 1000) return prior;
              claimed = true;
              return {
                ...Object.fromEntries(rows.filter(([, time]) => time >= at - 172_800_000)),
                [key]: at,
              };
            },
          );
          if (!claimed) continue;
          current();
          await this.options.execute(rule, { signal: controller.signal, assertDue: current });
          if (!controller.signal.aborted) this.options.notify(rule, true);
        } catch {
          if (!controller.signal.aborted) this.options.notify(rule, false);
        }
      }
    } finally {
      if (this.active === controller) this.active = undefined;
    }
  }
}
