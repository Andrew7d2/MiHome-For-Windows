import { UserVisibleError } from '../shared/errors';
import { collectSamples, retention } from '../shared/analytics';
import { demoHistory } from '../shared/demo';
import { orderScope } from '../shared/device-ui';
import {
  dayStart,
  energyDashboard,
  localDailyEnergy,
  mergeDailyEnergy,
  reconcileDailyEnergy,
} from '../shared/energy';
import { DAILY_ENERGY_RETENTION_MS, SAMPLE_RETENTION_MS } from '../shared/history-data';
import { tariffCycleKey } from '../shared/tariff';
import type { DailyEnergyPoint, HistoryPoint, Notice, Snapshot } from '../shared/types';
import { environmentHistory } from './cloud-history';
import { cloudDailyEnergy } from './energy-history';
import type { DeviceSpec, MijiaClient } from './protocol';
import type { Store } from './store';

interface HistoryHost {
  readonly snapshot: Snapshot;
  readonly scopeGeneration: number;
  readonly store: Store;
  readonly client: MijiaClient;
  notice(title: string, body: string, level: Notice['level']): void;
}

export class HomeHistory {
  private energyPersistence: Promise<void> = Promise.resolve();
  private energyRequest = 0;
  private energyRevisions = new Map<string, { request: number; at: number }>();
  private sampleSignatures = new Map<string, string>();

  constructor(
    private readonly host: HistoryHost,
    private readonly specs: () => Map<string, DeviceSpec>,
  ) {}

  private scope() {
    const { account, homeId } = this.host.snapshot;
    return this.host.store.scope(account?.id ?? 'none', homeId);
  }

  private assertCurrent(generation: number) {
    if (generation !== this.host.scopeGeneration)
      throw new UserVisibleError('家庭已切换，请重新打开设备');
  }

  async energyHistory(days: number): Promise<DailyEnergyPoint[]> {
    if (!Number.isInteger(days) || days < 1 || days > 400)
      throw new UserVisibleError('用电历史范围无效');
    const now = Date.now();
    const devices = structuredClone(this.host.snapshot.devices);
    if (this.host.snapshot.mode === 'demo') return localDailyEnergy(demoHistory(), devices, now);
    if (this.host.snapshot.mode !== 'live') return [];
    const generation = this.host.scopeGeneration;
    const request = ++this.energyRequest;
    const scope = this.scope();
    const specs = this.specs();
    const data = await this.host.store.history.readSamples(scope, now - SAMPLE_RETENTION_MS, now);
    if (generation !== this.host.scopeGeneration) return [];
    const local = localDailyEnergy(data, devices, now);
    const cloud = await cloudDailyEnergy(this.host.client, devices, specs, days, now);
    if (generation !== this.host.scopeGeneration) return [];
    let result: DailyEnergyPoint[] = [];
    const commit = this.energyPersistence
      .catch(() => {})
      .then(async () => {
        if (generation !== this.host.scopeGeneration) return;
        const revisionKey = (point: DailyEnergyPoint) =>
          JSON.stringify([scope, point.did, dayStart(point.at), point.source]);
        const incoming = mergeDailyEnergy([...local, ...cloud], now).filter(
          (point) => (this.energyRevisions.get(revisionKey(point))?.request ?? 0) <= request,
        );
        const committedAt = Date.now();

        result = await this.host.store.history.mergeDaily(scope, incoming, committedAt, () =>
          this.assertCurrent(generation),
        );
        const committed = new Map(result.map((point) => [revisionKey(point), point]));
        for (const point of incoming) {
          const key = revisionKey(point);
          const row = committed.get(key);
          if (row?.at === point.at && row.kwh === point.kwh)
            this.energyRevisions.set(key, { request, at: point.at });
        }
        for (const [key, revision] of this.energyRevisions)
          if (revision.at < committedAt - DAILY_ENERGY_RETENTION_MS)
            this.energyRevisions.delete(key);
      });
    this.energyPersistence = commit;
    await commit.catch((error) => {
      if (generation === this.host.scopeGeneration) throw error;
    });
    if (generation !== this.host.scopeGeneration) return [];
    await this.checkEnergyBudget(generation, result, data).catch(() => {});
    if (generation !== this.host.scopeGeneration) return [];
    const deviceIds = new Set(devices.map((device) => device.did));
    return result.filter(
      (point) => deviceIds.has(point.did) && point.at >= now - days * 86_400_000,
    );
  }

  async history(days: number): Promise<HistoryPoint[]> {
    if (![1, 7, 30, 400].includes(days)) throw new UserVisibleError('历史范围无效');
    if (this.host.snapshot.mode === 'demo') return demoHistory();
    if (this.host.snapshot.mode !== 'live') return [];
    const generation = this.host.scopeGeneration;
    const now = Date.now();
    const devices = structuredClone(this.host.snapshot.devices);
    const from = now - days * 86_400_000;
    const data = await this.host.store.history.readSamples(this.scope(), from, now);
    if (generation !== this.host.scopeGeneration) return [];
    let cloud: HistoryPoint[] = [];
    if (days <= 30) {
      try {
        cloud = await environmentHistory(this.host.client, devices, days, now);
      } catch {}
    }
    if (generation !== this.host.scopeGeneration) return [];
    return retention([...data, ...cloud], now).filter((point) => point.at >= from);
  }

  async sample(): Promise<void> {
    if (this.host.snapshot.mode !== 'live') return;
    const generation = this.host.scopeGeneration;
    const scope = this.scope();
    const now = Date.now();
    const points = collectSamples(this.host.snapshot.devices, now);
    // 相同采样时间和读数不重复写入。

    const signature = JSON.stringify([Math.floor(now / 86_400_000), points]);
    if (this.sampleSignatures.get(scope) === signature) return;
    await this.host.store.history.appendSamples(scope, points, now, () =>
      this.assertCurrent(generation),
    );
    if (generation !== this.host.scopeGeneration) return;
    this.sampleSignatures.delete(scope);
    this.sampleSignatures.set(scope, signature);
    while (this.sampleSignatures.size > 20)
      this.sampleSignatures.delete(this.sampleSignatures.keys().next().value!);
    if (this.host.snapshot.settings.energyBudgets?.[orderScope(this.host.snapshot)]) {
      try {
        const [history, daily] = await Promise.all([
          this.host.store.history.readSamples(scope, now - SAMPLE_RETENTION_MS, now),
          this.host.store.history.readDaily(scope, now - DAILY_ENERGY_RETENTION_MS, now),
        ]);
        if (generation === this.host.scopeGeneration)
          await this.checkEnergyBudget(
            generation,
            reconcileDailyEnergy(
              daily,
              localDailyEnergy(history, this.host.snapshot.devices, now),
              now,
            ),
            history,
          );
      } catch {
        // Budget notification depends on readable records and a durable monthly receipt.
      }
    }
  }

  private async checkEnergyBudget(
    generation: number,
    daily: DailyEnergyPoint[],
    history: HistoryPoint[],
  ) {
    if (
      generation !== this.host.scopeGeneration ||
      this.host.snapshot.mode !== 'live' ||
      !this.host.snapshot.homeId
    )
      return;
    const { devices, settings } = this.host.snapshot;
    const scope = orderScope(this.host.snapshot);
    const budget = settings.energyBudgets?.[scope];
    if (!budget) return;
    const now = Date.now();
    const { monthCost } = energyDashboard(
      devices,
      daily,
      settings.electricityPrice,
      now,
      settings.electricityTariff,
      history,
      scope,
    );
    if (monthCost === null || monthCost < (budget.amount * budget.threshold) / 100) return;
    const month = tariffCycleKey(now, 'month');
    let notify = false;
    await this.host.store.update(`energy-budget-${this.scope()}.json`, '', (prior) => {
      this.assertCurrent(generation);
      if (typeof prior !== 'string' || (prior && !/^\d{4}-\d{2}$/.test(prior)))
        throw new UserVisibleError('预算记录无效');
      if (prior >= month || this.host.snapshot.settings.energyBudgets?.[scope] !== budget)
        return prior;
      notify = true;
      return month;
    });
    if (notify && generation === this.host.scopeGeneration)
      this.host.notice(
        '电费预算提醒',
        `本月已记录用电估算费用 ${monthCost.toFixed(2)} 元，达到 ${budget.threshold}% 预算阈值。`,
        'warning',
      );
  }
}
