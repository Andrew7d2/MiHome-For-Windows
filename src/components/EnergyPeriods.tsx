import { useMemo, useState } from 'react';
import { energyDashboard } from '../../shared/energy';
import { energyPeriods } from '../../shared/energy-periods';
import type { DailyEnergyPoint, Device, HistoryPoint, Settings } from '../../shared/types';
import { SectionHeading } from './ui';

export function EnergyPeriods({
  settings,
  devices,
  daily,
  history,
  scope,
  save,
}: {
  settings: Settings;
  devices: Device[];
  daily: DailyEnergyPoint[];
  history: HistoryPoint[];
  scope: string;
  save: (settings: Settings) => Promise<void>;
}) {
  const budget = settings.energyBudgets?.[scope];
  const [amount, setAmount] = useState(budget ? String(budget.amount) : '');
  const [threshold, setThreshold] = useState(budget?.threshold ?? 80);
  const { electricityPrice: price, electricityTariff: tariff } = settings;
  const data = useMemo(() => {
    const now = Date.now();
    const dashboard = energyDashboard(devices, daily, price, now, tariff, history, scope);
    return energyPeriods(dashboard, now, !tariff || tariff.mode === 'flat' ? price : undefined);
  }, [devices, daily, history, price, tariff, scope]);
  const standby = devices.flatMap((device) => {
    const rows = history.filter(
      (point) =>
        point.did === device.did &&
        point.key === 'power-standby' &&
        point.source === 'local' &&
        point.value >= 0,
    );
    if (rows.length < 3) return [];
    return [
      {
        device,
        samples: rows.length,
        average: rows.reduce((sum, row) => sum + row.value, 0) / rows.length,
      },
    ];
  });
  const format = (value: number | null, unit: string) =>
    value === null ? '—' : `${value.toFixed(2)} ${unit}`;
  const setBudget = (remove: boolean) => {
    const next = { ...settings.energyBudgets };
    if (remove) delete next[scope];
    else next[scope] = { amount: Number(amount), threshold };
    void save({ ...settings, energyBudgets: next });
  };
  const stats = (item: typeof data.yearToDate) =>
    `${format(item.kwh, '度')} · ${format(item.estimatedCost, '元')} · ${item.observed}/${item.days} 日有记录${item.partial && item.days ? '（部分）' : ''}`;
  return (
    <section className="panel energy-periods-panel">
      <SectionHeading
        title="用电对比与预算"
        subtitle="费用按当前电价方案估算，历史日期仅采用已记录用电。"
      />
      <dl className="energy-periods-grid">
        {(
          [
            [`本月前 ${data.comparisonDays} 日`, data.thisMonth],
            ['上月同期', data.previousMonth],
            [`${data.year} 年至昨日`, data.yearToDate],
          ] as const
        ).map(([label, item]) => {
          return (
            <div className="energy-period-stat" key={label}>
              <dt>{label}</dt>
              <dd>
                <strong>{format(item.kwh, '度')}</strong>
                <span>{format(item.estimatedCost, '元')}</span>
                <small>
                  {item.observed}/{item.days} 日有记录{item.partial && item.days ? '（部分）' : ''}
                </small>
              </dd>
            </div>
          );
        })}
        <div className="energy-period-stat energy-period-forecast">
          <dt>月底估算</dt>
          <dd>
            {data.forecastKwh === null
              ? '完整数据不足，暂无法估算'
              : `${format(data.forecastKwh, '度')} · ${data.forecastCost === null ? '当前计价方案缺少可用的预测费用依据' : format(data.forecastCost, '元')}`}
          </dd>
        </div>
      </dl>
      <details>
        <summary>年度各月用电</summary>
        <table aria-label="年度各月用电">
          <tbody>
            {data.months.map((row, i) => (
              <tr key={i}>
                <th scope="row">{i + 1} 月</th>
                <td>{row.days ? stats(row) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
      <details>
        <summary>设备耗电排行</summary>
        {data.ranking.length ? (
          <ol>
            {data.ranking.map((device) => (
              <li key={device.did}>
                {device.name} · {format(device.monthKwh, '度')}
              </li>
            ))}
          </ol>
        ) : (
          <p>本月暂无设备用电记录。</p>
        )}
      </details>
      <details>
        <summary>待机功耗</summary>
        {standby.length ? (
          <ul>
            {standby.map(({ device, samples, average }) => (
              <li key={device.did}>
                {device.name} · {format(average, 'W')} · {samples} 条待机样本的平均值
              </li>
            ))}
          </ul>
        ) : (
          <p>待机状态与功率同时确认的样本不足。</p>
        )}
      </details>
      <div className="energy-budget-editor">
        <label>
          月度预算（元）
          <input
            type="number"
            min={1}
            max={1000000}
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
          />
        </label>
        <label>
          提醒阈值（%）
          <input
            type="number"
            min={1}
            max={100}
            value={threshold}
            onChange={(event) => setThreshold(Number(event.target.value))}
          />
        </label>
        <div className="energy-budget-actions">
          <button
            type="button"
            className="button primary small"
            disabled={
              !(
                Number(amount) >= 1 &&
                Number(amount) <= 1000000 &&
                Number.isInteger(threshold) &&
                threshold >= 1 &&
                threshold <= 100
              )
            }
            onClick={() => setBudget(false)}
          >
            保存预算
          </button>
          {budget && (
            <button
              type="button"
              className="text-button"
              onClick={() => {
                setBudget(true);
                setAmount('');
              }}
            >
              移除预算
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
