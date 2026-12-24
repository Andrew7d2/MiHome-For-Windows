import { UserVisibleError } from '../shared/errors';
import { createHash } from 'node:crypto';
import { validateDailyTasks, type ScheduledTask } from '../shared/daily-tasks';
import { taskMatchesDay } from '../shared/automation';

const MINUTE = 60_000;
const JOURNAL = 'daily-task-journal.json';
type Tracker = { key: string; signature: string; observed: number };
type Journal = {
  version: 1;
  cursor: number;
  highWater: number;
  day: string;
  receipts: string[];
  pending: string[];
  trackers: Tracker[];
  blocked?: boolean;
};
export interface DailyTaskContext {
  signal: AbortSignal;
  assertDue: () => void;
}
interface DailyTaskNotice {
  title: string;
  body: string;
  level: 'info' | 'warning';
}
interface Options {
  store: {
    read<T>(name: string, fallback: T, options: { strict: true }): Promise<T>;
    save(name: string, value: unknown): Promise<void>;
  };
  tasks: () => ScheduledTask[];
  enabled?: () => boolean;
  execute: (task: ScheduledTask, context: DailyTaskContext) => Promise<void>;
  notify: (notice: DailyTaskNotice) => void;
  now?: () => number;
}
const hashCache = new Map<string, string>();
const hash = (value: unknown) => {
  const key = JSON.stringify(value);
  const existing = hashCache.get(key);
  if (existing !== undefined) return existing;
  const digest = createHash('sha256').update(key).digest('hex');
  hashCache.set(key, digest);
  if (hashCache.size > 512) hashCache.delete(hashCache.keys().next().value!);
  return digest;
};
const keyOf = (task: ScheduledTask) => hash([task.accountId, task.id]);
const signature = (task: ScheduledTask) =>
  task.action === 'operations' || task.repeat
    ? hash(task)
    : hash([
        task.id,
        task.accountId,
        task.homeId,
        task.did,
        task.model,
        task.siid,
        task.piid,
        task.time,
        task.action,
        task.enabled,
        task.createdAt,
        task.name ?? '',
        task.deviceName ?? '',
      ]);
const minuteOf = (time: number) => Math.floor(time / MINUTE);
const dayOf = (time: number) => {
  const date = new Date(time);
  return `${date.getFullYear().toString().padStart(4, '0')}-${(date.getMonth() + 1).toString().padStart(2, '0')}-${date.getDate().toString().padStart(2, '0')}`;
};
const timeOf = (time: number) => {
  const date = new Date(time);
  return `${date.getHours().toString().padStart(2, '0')}:${date.getMinutes().toString().padStart(2, '0')}`;
};
function validJournal(raw: unknown): raw is Journal {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const value = raw as Journal;
  const integer = (n: unknown) =>
    Number.isSafeInteger(n) && Number(n) >= 0 && Number(n) <= 144_000_000_000;
  const digest = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  return (
    value.version === 1 &&
    integer(value.cursor) &&
    integer(value.highWater) &&
    value.highWater >= value.cursor &&
    typeof value.day === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(value.day) &&
    Array.isArray(value.receipts) &&
    value.receipts.length <= 4096 &&
    value.receipts.every(digest) &&
    new Set(value.receipts).size === value.receipts.length &&
    Array.isArray(value.pending) &&
    value.pending.length <= 100 &&
    value.pending.every(digest) &&
    new Set(value.pending).size === value.pending.length &&
    Array.isArray(value.trackers) &&
    value.trackers.length <= 100 &&
    value.trackers.every(
      (tracker) =>
        tracker && digest(tracker.key) && digest(tracker.signature) && integer(tracker.observed),
    ) &&
    new Set(value.trackers.map((tracker) => tracker.key)).size === value.trackers.length &&
    (value.blocked === undefined || typeof value.blocked === 'boolean')
  );
}
function occurrence(task: ScheduledTask, after: number, through: number): number | undefined {
  const [hour, minute] = task.time.split(':').map(Number);
  for (let offset = 0; offset < 8; offset++) {
    const date = new Date(through * MINUTE);
    date.setDate(date.getDate() - offset);
    date.setHours(hour, minute, 0, 0);
    const candidate = minuteOf(date.getTime());
    if (
      taskMatchesDay(task.repeat, date, dayOf(date.getTime())) &&
      timeOf(date.getTime()) === task.time &&
      candidate > after &&
      candidate <= through
    )
      return candidate;
  }
  return undefined;
}

export class DailyTaskScheduler {
  private journal?: Journal;
  private active = false;
  private poisoned = false;
  private epoch = 0;
  private timer?: NodeJS.Timeout;
  private processing?: Promise<void>;
  private inFlight = new Set<AbortController>();
  private executionQueue: (() => void)[] = [];
  private executing = 0;
  private persistence: Promise<void> = Promise.resolve();
  private readonly now: () => number;
  constructor(private readonly options: Options) {
    this.now = options.now ?? Date.now;
  }
  async start(timer = true): Promise<void> {
    this.active = true;
    if (this.processing) await this.processing;
    if (!this.journal && !this.poisoned) {
      try {
        const raw = await this.options.store.read<unknown>(JOURNAL, undefined, { strict: true });
        if (raw !== undefined && !validJournal(raw)) throw new Error('journal');
        this.journal = raw ?? {
          version: 1,
          cursor: minuteOf(this.now()),
          highWater: minuteOf(this.now()),
          day: dayOf(this.now()),
          receipts: [],
          pending: [],
          trackers: [],
        };
      } catch {
        this.failClosed();
      }
    }
    if (this.journal?.pending.length && !this.poisoned) {
      const count = this.journal.pending.length;
      this.journal.pending = [];
      try {
        await this.persist();
        this.options.notify({
          title: '定时任务执行未确认',
          body: `${count} 项任务在关闭、休眠或中断前未能确认结果，仅作提醒，不会补执行或重试。`,
          level: 'warning',
        });
      } catch {
        this.failClosed();
      }
    }
    await this.tick(true);
    if (timer && this.active && !this.poisoned) {
      clearInterval(this.timer);
      this.timer = setInterval(() => void this.tick(), 1000);
      this.timer.unref();
    }
  }
  tick(recovery = false): Promise<void> {
    if (this.processing) return this.processing;
    const task = this.process(recovery)
      .catch(() => this.failClosed())
      .finally(() => {
        if (this.processing === task) this.processing = undefined;
      });
    this.processing = task;
    return task;
  }
  suspend(): void {
    this.epoch++;
    this.active = false;
    this.executionQueue = [];
    clearInterval(this.timer);
    for (const controller of this.inFlight) controller.abort();
  }
  stop(): void {
    this.suspend();
  }
  async resume(timer = true): Promise<void> {
    await this.start(timer);
  }
  private failClosed(): void {
    if (this.poisoned) return;
    this.poisoned = true;
    this.suspend();
    this.options.notify({
      title: '定时任务已暂停',
      body: '执行记录无法安全读取或保存，原文件已保留。本次不会控制设备；请检查本地存储后重启。',
      level: 'warning',
    });
  }
  private persist(): Promise<void> {
    const work = this.persistence.then(() =>
      this.options.store.save(JOURNAL, structuredClone(this.journal)),
    );
    this.persistence = work;
    return work;
  }
  private pump(): void {
    while (this.executing < 3 && this.executionQueue.length) {
      this.executing++;
      this.executionQueue.shift()!();
    }
  }
  private async finish(key: string, notice: DailyTaskNotice): Promise<void> {
    if (!this.journal?.pending.includes(key)) return;
    this.journal.pending = this.journal.pending.filter((value) => value !== key);
    try {
      await this.persist();
      this.options.notify(notice);
    } catch {
      this.failClosed();
    }
  }
  private async process(recovery: boolean): Promise<void> {
    if (!this.active || this.poisoned || !this.journal) return;
    const now = this.now(),
      current = minuteOf(now),
      day = dayOf(now),
      journal = this.journal,
      epoch = this.epoch;
    const tasks = validateDailyTasks(this.options.tasks());
    const oldTrackers = new Map(journal.trackers.map((tracker) => [tracker.key, tracker]));
    let changed = false;
    const trackers = tasks.map((task) => {
      const key = keyOf(task),
        before = oldTrackers.get(key),
        digest = signature(task);
      if (before?.signature === digest) return before;
      changed = true;
      return { key, signature: digest, observed: current };
    });
    if (trackers.length !== journal.trackers.length) changed = true;
    journal.trackers = trackers;
    let missed = 0;
    // An occurrence may only send during its claimed minute. Discard expired
    // queued work before adding claims, including preparations still awaiting I/O.
    if (current !== journal.cursor && journal.pending.length) {
      missed = journal.pending.length;
      journal.pending = [];
      this.executionQueue = [];
      for (const controller of this.inFlight) controller.abort();
      changed = true;
    }
    if (day > journal.day) {
      missed += journal.pending.length;
      journal.pending = [];
      this.executionQueue = [];
      for (const controller of this.inFlight) controller.abort();
      journal.day = day;
      journal.receipts = [];
      journal.blocked = false;
      changed = true;
    }
    const prior = journal.cursor;
    const movingForward = current > journal.highWater;
    const gap = recovery || current > prior + 1;
    const due: ScheduledTask[] = [];
    for (let index = 0; index < tasks.length; index++) {
      const task = tasks[index],
        tracker = trackers[index];
      if (
        this.options.enabled?.() === false ||
        !task.enabled ||
        day < journal.day ||
        journal.blocked ||
        journal.receipts.includes(tracker.key)
      )
        continue;
      const through = gap ? current : current - 1;
      const latest = occurrence(
        task,
        Math.max(prior, tracker.observed, minuteOf(task.createdAt)),
        through,
      );
      if (gap && latest !== undefined) {
        missed++;
        if (dayOf(latest * MINUTE) === journal.day) {
          if (journal.receipts.length >= 4096) {
            journal.blocked = true;
            changed = true;
            break;
          }
          journal.receipts.push(tracker.key);
        }
        changed = true;
      }
      if (
        !gap &&
        movingForward &&
        current > tracker.observed &&
        current > minuteOf(task.createdAt) &&
        timeOf(now) === task.time &&
        taskMatchesDay(task.repeat, new Date(now), day) &&
        day === journal.day
      ) {
        if (journal.receipts.length >= 4096) {
          journal.blocked = true;
          missed++;
          changed = true;
          break;
        }
        journal.receipts.push(tracker.key);
        journal.pending.push(hash([tracker.key, day]));
        due.push(task);
        changed = true;
      }
    }
    if (current > journal.cursor) {
      journal.cursor = current;
      changed = true;
    }
    if (current > journal.highWater) {
      journal.highWater = current;
      changed = true;
    }
    if (changed) await this.persist();
    if (missed)
      this.options.notify({
        title: '错过每日定时任务',
        body: `${missed} 项任务因应用关闭、休眠、准备超时或时间跳变而错过或结果未确认，仅作提醒，不会补执行。`,
        level: 'warning',
      });
    if (!this.active || this.poisoned || epoch !== this.epoch) return;
    for (const task of due) {
      const controller = new AbortController(),
        digest = signature(task);
      const assertDue = () => {
        if (
          this.options.enabled?.() === false ||
          !this.active ||
          this.poisoned ||
          epoch !== this.epoch ||
          controller.signal.aborted ||
          minuteOf(this.now()) !== current ||
          dayOf(this.now()) !== day ||
          journal.highWater > current ||
          !this.options
            .tasks()
            .some(
              (value) =>
                keyOf(value) === keyOf(task) && value.enabled && signature(value) === digest,
            )
        )
          throw new UserVisibleError('已错过执行时间或任务已变化，本次不会补执行。');
      };
      this.executionQueue.push(() => {
        this.inFlight.add(controller);
        void Promise.resolve()
          .then(() => {
            assertDue();
            return this.options.execute(task, { signal: controller.signal, assertDue });
          })
          .then(
            () =>
              this.finish(hash([keyOf(task), day]), {
                title: '每日定时任务已提交',
                body: `${task.name ?? task.deviceName ?? '设备'} · ${task.time} ${task.action === 'on' ? '打开' : task.action === 'off' ? '关闭' : '执行动作'}。请以设备实际状态为准。`,
                level: 'info',
              }),
            () =>
              this.finish(hash([keyOf(task), day]), {
                title: '每日定时任务未完成',
                body: `${task.name ?? task.deviceName ?? '设备'} · ${task.time} 未能确认执行。本次不会补执行或重试。`,
                level: 'warning',
              }),
          )
          .finally(() => {
            this.inFlight.delete(controller);
            this.executing--;
            this.pump();
          });
      });
    }
    this.pump();
  }
}
