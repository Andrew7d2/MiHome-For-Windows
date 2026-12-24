import { UserVisibleError } from '../shared/errors';
import { isHistoryPoint, isDailyEnergyPoint } from '../shared/history-data';
import { readFile, writeFile, rename, mkdir, unlink, readdir } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { HistoryStorage } from './history-storage';
export class Store {
  private updates = new Map<string, Promise<unknown>>();
  readonly history = new HistoryStorage(this);
  constructor(readonly directory: string) {}
  async update<T>(name: string, fallback: T, transform: (value: T) => T): Promise<T> {
    return this.serial(name, async () => {
      const previous = await this.read(name, fallback, { strict: true });
      const next = transform(previous);
      await this.save(name, next);
      return next;
    });
  }
  async serial<T>(name: string, work: () => Promise<T>): Promise<T> {
    const task = (this.updates.get(name) ?? Promise.resolve()).catch(() => {}).then(work);
    this.updates.set(name, task);
    try {
      return await task;
    } finally {
      if (this.updates.get(name) === task) this.updates.delete(name);
    }
  }
  private file(name: string) {
    if (
      !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(name) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)
    )
      throw new UserVisibleError('存储名称无效');
    return path.join(this.directory, name);
  }
  async read<T>(name: string, fallback: T, options: { strict?: boolean } = {}): Promise<T> {
    try {
      const value = JSON.parse(await readFile(this.file(name), 'utf8')) as T;
      if (options.strict && Array.isArray(fallback) && !Array.isArray(value))
        throw new Error('invalid');
      if (options.strict && Array.isArray(value)) {
        const validate = /^history-[a-z0-9]+\.json$/i.test(name)
          ? isHistoryPoint
          : /^daily-energy-[a-z0-9]+\.json$/i.test(name)
            ? isDailyEnergyPoint
            : undefined;
        if (validate) {
          const invalid = value.filter((row) => !validate(row));
          if (invalid.length) {
            const quarantine = `quarantine-${name}`;
            const existing = await this.bytes(quarantine);
            if (!existing) await this.save(quarantine, invalid);
            else if (existing.toString('utf8') !== JSON.stringify(invalid))
              await this.save(`quarantine-${randomUUID()}-${name}`, invalid);
            return value.filter(validate) as T;
          }
        }
      }
      return value;
    } catch (error) {
      if (options.strict && (error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw new UserVisibleError('本地数据读取失败，原文件已保留，请检查文件权限或从备份恢复。');
      return fallback;
    }
  }
  async atomic(name: string, data: string | Buffer): Promise<void> {
    const target = this.file(name);
    await mkdir(this.directory, { recursive: true });
    const tmp = `${target}.${randomUUID()}.tmp`;
    try {
      await writeFile(tmp, data, { mode: 0o600, flush: true });
      await rename(tmp, target);
    } finally {
      await unlink(tmp).catch(() => {});
    }
  }
  async save(name: string, data: unknown): Promise<void> {
    await this.atomic(name, JSON.stringify(data));
  }
  async remove(name: string): Promise<void> {
    try {
      await unlink(this.file(name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  async names(prefix: string): Promise<string[]> {
    try {
      const entries = await readdir(this.directory, { withFileTypes: true });
      return entries
        .filter((entry) => entry.isFile() && entry.name.startsWith(prefix))
        .map((entry) => entry.name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return [];
    }
  }
  async bytes(name: string): Promise<Buffer | null> {
    try {
      return await readFile(this.file(name));
    } catch {
      return null;
    }
  }
  scope(account: string, home: string): string {
    return createHash('sha256').update(`${account}\0${home}`).digest('hex').slice(0, 24);
  }
}
