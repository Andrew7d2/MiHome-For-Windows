import {
  ENVIRONMENT_GAP_MS,
  ENVIRONMENT_METRICS,
  environmentReadings,
  formatEnvironmentValue,
  measurementName,
} from './environment';
import { brightnessPercent } from './device-ui';
import { meterReading } from './meter';
import { maintenancePercent } from './maintenance';
import { choiceLabel } from './property-labels';
import type { Device, PropertyView } from './types';
import { washerRuntime, formatWorkDuration, formatWorkFinish } from './washer-state';

export interface DeviceSummaryLine {
  text: string;
  stale: boolean;
}

function washerSummary(device: Device, now: number): DeviceSummaryLine[] {
  const runtime = washerRuntime(device, now);
  const lines: DeviceSummaryLine[] = [];
  if ((runtime.running || runtime.paused) && runtime.remaining !== null)
    lines.push({
      text: `剩余 ${formatWorkDuration(runtime.remaining)}`,
      stale: runtime.remainingStale,
    });
  if (runtime.finish !== null)
    lines.push({
      text: `预计 ${formatWorkFinish(runtime.finish, now)} 结束`,
      stale: false,
    });
  else if (runtime.label) lines.push({ text: runtime.label, stale: runtime.stateStale });
  return lines;
}

export function deviceSummary(device: Device, now = Date.now()): DeviceSummaryLine[] {
  if (!Number.isFinite(now)) return [];
  if (device.kind === 'washer') return washerSummary(device, now);
  const stale = (p: PropertyView) =>
    !device.online ||
    p.status !== 'ok' ||
    (!p.access.includes('write') &&
      (!Number.isFinite(p.updatedAt) ||
        p.updatedAt! > now ||
        now - p.updatedAt! > ENVIRONMENT_GAP_MS));
  const properties = device.properties
    .filter((p) => p.access.includes('read') && ['ok', 'stale'].includes(p.status))
    .sort((a, b) => Number(stale(a)) - Number(stale(b)) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  const numeric = (p: PropertyView) =>
    /^(?:float|double|u?int(?:8|16|32|64)?)$/.test(p.format) &&
    !p.values?.length &&
    typeof p.value === 'number' &&
    Number.isFinite(p.value) &&
    (!p.range || (p.value >= p.range[0] && p.value <= p.range[1]));
  const find = (names: string[]) =>
    properties.find((p) => names.includes(measurementName(p.name)) && numeric(p));
  const numberText = (value: number) => String(Number(value.toFixed(2)));
  const lines: DeviceSummaryLine[] = [];
  const add = (text: string, sources: PropertyView[]) => {
    if (lines.length < 2) lines.push({ text, stale: sources.some(stale) });
  };
  const meters = properties
    .filter(numeric)
    .map((p) => ({ p, reading: meterReading(p, device) }))
    .filter((entry) => entry.reading?.value !== null && entry.reading?.value !== undefined);
  const power = meters.find((entry) => entry.reading!.label === '当前功率');
  if (power) add(`当前功率 ${numberText(power.reading!.value!)} W`, [power.p]);
  else if (device.properties.some((p) => meterReading(p, device)?.label === '当前功率'))
    lines.push({ text: '当前功率 暂不可读', stale: false });
  if (device.kind === 'speaker' && device.nowPlaying?.title) {
    const track = device.nowPlaying;
    if (lines.length < 2)
      lines.push({
        text: `${track.title}${track.artist ? ` · ${track.artist}` : ''}`,
        stale:
          !device.online ||
          track.stale ||
          !Number.isFinite(track.updatedAt) ||
          track.updatedAt > now ||
          now - track.updatedAt > ENVIRONMENT_GAP_MS,
      });
  }
  if (device.kind === 'light') {
    const brightness = find(['brightness']);
    const color = find(['color-temperature']);
    if (brightness) {
      const value = brightnessPercent(brightness, brightness.value as number);
      if (value >= 0 && value <= 100) add(`亮度 ${numberText(value)}%`, [brightness]);
    }
    if (
      color &&
      ['kelvin', 'k'].includes((color.unit ?? '').toLowerCase()) &&
      (color.value as number) > 0
    )
      add(`色温 ${numberText(color.value as number)} K`, [color]);
  }
  if (device.kind === 'climate') {
    for (const [names, label] of [
      [['current-temperature', 'indoor-temperature', 'temperature'], '当前温度'],
      [['target-temperature'], '设定温度'],
    ] as const) {
      const p = find([...names]);
      if (!p) continue;
      const unit = (p.unit ?? '').toLowerCase();
      let value = p.value as number;
      if (['fahrenheit', '°f'].includes(unit)) value = ((value - 32) * 5) / 9;
      else if (!['celsius', 'degree-celsius', '°c', '℃'].includes(unit)) continue;
      if (value >= -100 && value <= 150) add(`${label} ${numberText(value)}°C`, [p]);
    }
    const speeds = properties.filter((p) =>
      ['fan-level', 'speed-level', 'fan-speed', 'wind-speed', 'speed'].includes(
        measurementName(p.name),
      ),
    );
    const speed = speeds.find((p) => p.service === 'fan' || p.siid === 2) ?? speeds[0];
    const speedChoice = speed?.values?.find((choice) => choice.value === speed.value);
    if (speedChoice) add(`风速 ${choiceLabel(speed!, speedChoice.description)}`, [speed!]);
    else if (speed && numeric(speed) && (speed.value as number) >= 0) {
      if (
        ['percentage', 'percent', '%'].includes(speed.unit ?? '') &&
        (speed.value as number) <= 100
      )
        add(`风速 ${numberText(speed.value as number)}%`, [speed]);
      else if (['rpm', 'revolutions-per-minute'].includes(speed.unit ?? ''))
        add(`转速 ${numberText(speed.value as number)} rpm`, [speed]);
      else if (
        speed.range &&
        Number.isInteger(speed.value) &&
        speed.range[0] >= 0 &&
        speed.range[1] <= 100
      )
        add(`风速 ${speed.value} / ${speed.range[1]}`, [speed]);
    }
    const swing = properties.find(
      (p) =>
        ['horizontal-swing', 'swing-lr', 'horizontal-oscillation'].includes(
          measurementName(p.name),
        ) &&
        p.format === 'bool' &&
        typeof p.value === 'boolean',
    );
    if (swing) add(`左右摆风 ${swing.value ? '开启' : '关闭'}`, [swing]);
  }
  if (device.kind === 'curtain') {
    const position = find(['current-position', 'position']);
    if (
      position &&
      ['percentage', 'percent', '%'].includes(position.unit ?? '') &&
      (position.value as number) >= 0 &&
      (position.value as number) <= 100
    )
      add(`当前开合 ${numberText(position.value as number)}%`, [position]);
  }
  if (device.kind === 'camera') {
    const power = properties.find((p) => p.siid === 2 && p.piid === 1 && p.name === 'on');
    if (power && [true, false, 0, 1].includes(power.value as boolean | number))
      add(power.value === true || power.value === 1 ? '摄像已开启' : '摄像头休眠中', [power]);
  }
  const readings = environmentReadings([device], now);
  const temperatureHumidity = readings.filter((reading) =>
    ['temperature', 'humidity'].includes(reading.key),
  );
  if (temperatureHumidity.length)
    add(
      temperatureHumidity
        .map(
          (reading) =>
            `${formatEnvironmentValue(reading.value, reading.key)}${ENVIRONMENT_METRICS[reading.key].unit}`,
        )
        .join(' · '),
      temperatureHumidity.map((reading) => reading.property),
    );
  for (const key of ['pm2.5', 'co2', 'formaldehyde', 'tvoc', 'dust'] as const) {
    const reading = readings.find((entry) => entry.key === key);
    if (!reading) continue;
    const metric = ENVIRONMENT_METRICS[key];
    add(
      `${metric.label} ${formatEnvironmentValue(reading.value, key)}${metric.unit ? ` ${metric.unit}` : ''}`,
      [reading.property],
    );
    if (lines.length === 2) break;
  }
  for (const label of ['电压', '电流']) {
    const entry = meters.find((entry) => entry.reading!.label === label);
    if (entry)
      add(`${label} ${numberText(entry.reading!.value!)} ${entry.reading!.unit}`, [entry.p]);
  }
  const battery = properties.find((p) => numeric(p) && maintenancePercent(p, true) !== null);
  if (battery) add(`电量 ${maintenancePercent(battery, true)}%`, [battery]);
  const state = properties.find(
    (p) =>
      ['status', 'state', 'run-status', 'mode'].includes(measurementName(p.name)) &&
      p.values?.some((choice) => choice.value === p.value && choice.description.trim()),
  );
  if (state)
    add(
      choiceLabel(state, state.values!.find((choice) => choice.value === state.value)!.description),
      [state],
    );
  return lines;
}
