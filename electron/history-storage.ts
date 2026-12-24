import { UserVisibleError } from '../shared/errors';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { retention } from '../shared/analytics';
import { reconcileDailyEnergy } from '../shared/energy';
import {
  DAILY_ENERGY_RETENTION_MS,
  isDailyEnergyPoint,
  isHistoryPoint,
  sampleRetentionMs,
} from '../shared/history-data';
import type { DailyEnergyPoint, HistoryPoint } from '../shared/types';
import type { Store } from './store';

type Histories = { history: HistoryPoint; 'daily-energy': DailyEnergyPoint };
type Kind = keyof Histories;
type Row = Histories[Kind];

interface Shard {
  bucket: string;
  file: string;
  count: number;
  from: number;
  to: number;
  expires?: number;
  contentDigest?: string;
}

interface Manifest {
  version: 1;
  shards: Shard[];
  digest: string;
}

const manifestDigest = (shards: Shard[]) =>
  createHash('sha256').update(JSON.stringify(shards)).digest('hex');
const createManifest = (shards: Shard[]): Manifest => ({
  version: 1,
  shards,
  digest: manifestDigest(shards),
});

const noCheck = () => {};
const invalidHistory = () =>
  new UserVisibleError('本地数据读取失败，原文件已保留，请检查文件权限或从备份恢复。');

function bucket(kind: Kind, at: number): string {
  if (at > 253402300799999) return 'outlier';
  return new Date(at).toISOString().slice(0, kind === 'history' ? 10 : 7);
}

function byBucket<T extends Row>(kind: Kind, rows: T[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const point of rows) {
    const key = bucket(kind, point.at);
    const group = groups.get(key);
    if (group) group.push(point);
    else groups.set(key, [point]);
  }
  return groups;
}

function shardInfo(kind: Kind, date: string, file: string, rows: Row[]): Shard {
  let from = Infinity;
  let to = -Infinity;
  let expires = Infinity;
  for (const row of rows) {
    from = Math.min(from, row.at);
    to = Math.max(to, row.at);
    expires = Math.min(
      expires,
      row.at + ('key' in row ? sampleRetentionMs(row.key) : DAILY_ENERGY_RETENTION_MS),
    );
  }
  return {
    bucket: date,
    file,
    from,
    to,
    count: rows.length,
    expires: kind === 'history' ? expires : undefined,
    contentDigest: createHash('sha256').update(JSON.stringify(rows)).digest('hex'),
  };
}

function validManifest(value: unknown, prefix: string, kind: Kind): value is Manifest {
  if (!value || typeof value !== 'object') return false;
  const manifest = value as Partial<Manifest>;
  if (manifest.version !== 1 || !Array.isArray(manifest.shards)) return false;
  const files = new Set<string>();
  const buckets = new Set<string>();
  const date = kind === 'history' ? /^\d{4}-\d{2}-\d{2}$|^outlier$/ : /^\d{4}-\d{2}$|^outlier$/;
  for (const shard of manifest.shards) {
    if (
      !shard ||
      typeof shard !== 'object' ||
      typeof shard.bucket !== 'string' ||
      !date.test(shard.bucket) ||
      typeof shard.file !== 'string' ||
      !shard.file.startsWith(prefix + '-' + shard.bucket + '-') ||
      !/^[a-f0-9-]{36}\.json$/.test(shard.file.slice(prefix.length + shard.bucket.length + 2)) ||
      files.has(shard.file) ||
      buckets.has(shard.bucket) ||
      !Number.isInteger(shard.count) ||
      (shard.contentDigest !== undefined && !/^[a-f0-9]{64}$/.test(shard.contentDigest)) ||
      shard.count < 1 ||
      !Number.isFinite(shard.from) ||
      shard.from < 0 ||
      !Number.isFinite(shard.to) ||
      shard.to < shard.from ||
      bucket(kind, shard.from) !== shard.bucket ||
      bucket(kind, shard.to) !== shard.bucket ||
      (kind === 'history' && (!Number.isFinite(shard.expires) || (shard.expires ?? 0) < shard.from))
    )
      return false;
    files.add(shard.file);
    buckets.add(shard.bucket);
  }
  return manifest.digest === manifestDigest(manifest.shards);
}

/* A manifest is the commit point for a set of immutable date shards. */
export class HistoryStorage {
  private cleaned = new Set<string>();
  constructor(private readonly store: Store) {}

  readSamples(scope: string, from = -Infinity, to = Infinity): Promise<HistoryPoint[]> {
    return this.read(scope, 'history', from, to);
  }

  readDaily(scope: string, from = -Infinity, to = Infinity): Promise<DailyEnergyPoint[]> {
    return this.read(scope, 'daily-energy', from, to);
  }

  private prefix(kind: Kind, scope: string): string {
    if (!/^[a-z0-9]{1,64}$/.test(scope)) throw invalidHistory();
    return kind + '-' + scope + '-v2';
  }

  private async readShard<K extends Kind>(kind: K, shard: Shard): Promise<Histories[K][]> {
    const raw: unknown = await this.store.read(shard.file, null, { strict: true });
    const validate = kind === 'history' ? isHistoryPoint : isDailyEnergyPoint;
    if (
      !Array.isArray(raw) ||
      raw.length !== shard.count ||
      !raw.every(validate) ||
      raw.some((row: Row) => bucket(kind, row.at) !== shard.bucket)
    )
      throw invalidHistory();
    const rows = raw as Histories[K][];
    const actual = shardInfo(kind, shard.bucket, shard.file, rows);
    if (
      actual.from !== shard.from ||
      actual.to !== shard.to ||
      actual.expires !== shard.expires ||
      (shard.contentDigest !== undefined && actual.contentDigest !== shard.contentDigest)
    )
      throw invalidHistory();
    return rows;
  }

  private read<K extends Kind>(
    scope: string,
    kind: K,
    from: number,
    to: number,
  ): Promise<Histories[K][]> {
    const prefix = this.prefix(kind, scope);
    return this.store.serial(prefix, async () => {
      const manifest = await this.open(scope, kind, prefix);
      const result: Histories[K][] = [];
      for (const shard of manifest.shards) {
        if (shard.to < from || shard.from > to) continue;
        for (const row of await this.readShard(kind, shard))
          if (row.at >= from && row.at <= to) result.push(row);
      }
      return result.sort((a, b) => a.at - b.at);
    });
  }

  private async open<K extends Kind>(
    scope: string,
    kind: K,
    prefix: string,
    check = noCheck,
  ): Promise<Manifest> {
    const manifestFile = prefix + '.json';
    const raw: unknown = await this.store.read(manifestFile, undefined, { strict: true });
    check();
    if (raw !== undefined) {
      if (!validManifest(raw, prefix, kind)) throw invalidHistory();
      await this.removeOrphans(prefix, raw);
      return raw;
    }
    const legacy = kind + '-' + scope + '.json';
    const rows = await this.store.read<Histories[K][]>(legacy, [], { strict: true });
    check();
    const empty = createManifest([]);
    if (!rows.length) return empty;
    const manifest = await this.commit(kind, prefix, empty, byBucket(kind, rows), check, true);
    // Legacy records stay in place until every shard has been read back and the manifest committed.
    await this.store.remove(legacy).catch(() => {});
    await this.removeOrphans(prefix, manifest);
    return manifest;
  }

  private async removeOrphans(prefix: string, manifest: Manifest): Promise<void> {
    if (this.cleaned.has(prefix)) return;
    const kept = new Set(manifest.shards.map((shard) => shard.file));
    try {
      const shard = /^-(?:\d{4}-\d{2}(?:-\d{2})?|outlier)-[a-f0-9-]{36}\.json$/;
      const temporary = /^(.*\.json)\.[a-f0-9-]{36}\.tmp$/;
      for (const file of await this.store.names(prefix)) {
        const suffix = file.slice(prefix.length);
        if (shard.test(suffix) && !kept.has(file)) await this.store.remove(file);
        const target = temporary.exec(suffix)?.[1];
        if (target && (target === '.json' || shard.test(target))) await this.store.remove(file);
      }
      this.cleaned.add(prefix);
      if (this.cleaned.size > 64) this.cleaned.delete(this.cleaned.values().next().value!);
    } catch {
      // A previously committed index is still usable if cleanup fails.
    }
  }

  async appendSamples(
    scope: string,
    points: HistoryPoint[],
    now: number,
    check = noCheck,
  ): Promise<void> {
    const kind = 'history';
    const prefix = this.prefix(kind, scope);
    await this.store.serial(prefix, async () => {
      const manifest = await this.open(scope, kind, prefix, check);
      const incoming = byBucket(kind, points.filter(isHistoryPoint));
      const shards = new Map(manifest.shards.map((shard) => [shard.bucket, shard]));
      const candidates = new Set(incoming.keys());
      for (const shard of manifest.shards)
        if ((shard.expires ?? Infinity) < now || shard.to > now) candidates.add(shard.bucket);

      const updates = new Map<string, HistoryPoint[]>();
      for (const date of candidates) {
        const shard = shards.get(date);
        const before = shard ? await this.readShard(kind, shard) : [];
        check();
        const next = retention([...before, ...(incoming.get(date) ?? [])], now);
        if (!isDeepStrictEqual(before, next)) updates.set(date, next);
      }
      if (updates.size) await this.commit(kind, prefix, manifest, updates, check);
    });
  }

  mergeDaily(
    scope: string,
    points: DailyEnergyPoint[],
    now: number,
    check = noCheck,
  ): Promise<DailyEnergyPoint[]> {
    const kind = 'daily-energy';
    const prefix = this.prefix(kind, scope);
    return this.store.serial(prefix, async () => {
      const manifest = await this.open(scope, kind, prefix, check);
      const before = new Map<string, DailyEnergyPoint[]>();
      for (const shard of manifest.shards)
        before.set(shard.bucket, await this.readShard(kind, shard));
      check();
      // Reconcile by local calendar day before splitting so corrections at UTC month boundaries remain exact.
      const result = reconcileDailyEnergy([...before.values()].flat(), points, now);
      const next = byBucket(kind, result);
      const updates = new Map<string, DailyEnergyPoint[]>();
      for (const date of new Set([...before.keys(), ...next.keys()])) {
        const old = before.get(date) ?? [];
        const rows = next.get(date) ?? [];
        if (!isDeepStrictEqual(old, rows)) updates.set(date, rows);
      }
      if (updates.size) await this.commit(kind, prefix, manifest, updates, check);
      return result;
    });
  }

  private async commit<K extends Kind>(
    kind: K,
    prefix: string,
    previous: Manifest,
    updates: Map<string, Histories[K][]>,
    check: () => void,
    verify = false,
  ): Promise<Manifest> {
    const next = new Map(previous.shards.map((shard) => [shard.bucket, shard]));
    const staged: string[] = [];
    const retired: string[] = [];
    try {
      for (const [date, rows] of updates) {
        check();
        const old = next.get(date);
        if (old) retired.push(old.file);
        if (!rows.length) {
          next.delete(date);
          continue;
        }
        const file = prefix + '-' + date + '-' + randomUUID() + '.json';
        const shard = shardInfo(kind, date, file, rows);
        staged.push(file);
        await this.store.save(file, rows);
        if (verify && !isDeepStrictEqual(await this.readShard(kind, shard), rows))
          throw invalidHistory();
        next.set(date, shard);
      }
      check();
      const manifest = createManifest(
        [...next.values()].sort((a, b) => a.bucket.localeCompare(b.bucket)),
      );
      await this.store.save(prefix + '.json', manifest);
      await Promise.all(retired.map((file) => this.store.remove(file).catch(() => {})));
      return manifest;
    } catch (error) {
      await Promise.all(staged.map((file) => this.store.remove(file).catch(() => {})));
      throw error;
    }
  }
}
