import type { DailyEnergyPoint, HistoryPoint } from '../shared/types';
import { isDailyEnergyPoint, isHistoryPoint } from '../shared/history-data';
import { retention } from '../shared/analytics';
import { reconcileDailyEnergy } from '../shared/energy';
import type { Store } from './store';

export async function historyArchive(store: Store, scope: string) {
  const [history, daily] = await Promise.all([
    store.read<HistoryPoint[]>(`history-${scope}.json`, [], { strict: true }),
    store.read<DailyEnergyPoint[]>(`daily-energy-${scope}.json`, [], { strict: true }),
  ]);
  return { format: 'MiHome-Windows-history-v1', scope, exportedAt: Date.now(), history, daily };
}

export async function restoreHistoryArchive(
  store: Store,
  scope: string,
  raw: unknown,
  check: () => void,
  now = Date.now(),
) {
  const data = raw as Awaited<ReturnType<typeof historyArchive>>;
  if (!data || data.format !== 'MiHome-Windows-history-v1' || data.scope !== scope)
    throw new Error('请选择当前账号和家庭的历史备份。');
  if (
    !Array.isArray(data.history) ||
    !Array.isArray(data.daily) ||
    data.history.length > 500_000 ||
    data.daily.length > 200_000 ||
    !data.history.every(isHistoryPoint) ||
    !data.daily.every(isDailyEnergyPoint)
  )
    throw new Error('历史备份含有无效记录，尚未导入。');
  check();
  await store.update<HistoryPoint[]>(`history-${scope}.json`, [], (rows) => {
    check();
    return retention([...rows, ...data.history], now);
  });
  await store.update<DailyEnergyPoint[]>(`daily-energy-${scope}.json`, [], (rows) => {
    check();
    return reconcileDailyEnergy(rows, data.daily, now);
  });
}
