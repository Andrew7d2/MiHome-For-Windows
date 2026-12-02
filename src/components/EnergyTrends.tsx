import { useState, type ComponentProps } from 'react';
import { dayStart, energyDashboard, mergeDailyEnergy } from '../../shared/energy';
import type { DailyEnergyPoint } from '../../shared/types';
import type { ElectricityTariff } from '../../shared/tariff';
import { HistoryPanel } from './Insights';
import { Select } from './Select';

export function EnergyTrends({
  daily,
  energyBusy,
  tariff,
  scope,
  ...props
}: Omit<ComponentProps<typeof HistoryPanel>, 'title' | 'pattern' | 'tools' | 'gapMs' | 'series'> & {
  daily: DailyEnergyPoint[];
  energyBusy: boolean;
  tariff?: ElectricityTariff;
  scope?: string;
}) {
  const [mode, setMode] = useState('energy');
  const now = Date.now();
  const known = new Set(props.devices.map((device) => device.did));
  const data = energyDashboard(
    props.devices,
    daily,
    props.price ?? 0,
    now,
    tariff,
    props.history,
    scope,
  );
  const costs = new Map(
    data.pricedDaily.map((p) => [JSON.stringify([p.did, dayStart(p.at)]), p.cost]),
  );
  const history =
    mode === 'power'
      ? props.history
      : mergeDailyEnergy(daily, now)
          .filter((point) => known.has(point.did))
          .map((point) => ({
            at: dayStart(point.at),
            did: point.did,
            key: 'energy-day',
            value: point.kwh,
            source: point.source,
          }));
  return (
    <HistoryPanel
      {...props}
      pointCost={(p) => costs.get(JSON.stringify([p.did, dayStart(p.at)])) ?? null}
      title={mode === 'power' ? '功率趋势' : '用电趋势'}
      history={history}
      busy={mode === 'power' ? props.busy : energyBusy}
      pattern={mode === 'power' ? /^power$/ : /^energy-day$/}
      gapMs={mode === 'power' ? 15 * 60_000 : 36 * 3600_000}
      series={data.devices.map((device) => ({
        did: device.did,
        key: mode === 'power' ? 'power' : 'energy-day',
        label: `${device.name} · ${mode === 'power' ? '功率' : '每日用电'}`,
        unit: mode === 'power' ? 'W' : '度',
      }))}
      tools={
        <Select
          label="用电趋势类型"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'energy', label: '用电趋势' },
            { value: 'power', label: '功率趋势' },
          ]}
        />
      }
    />
  );
}
