import type { Device, PropertyView } from './types';
import { measurementName } from './environment';

const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const nonCumulative: Record<string, string> = {
  'chuangmi.plug.212a01': '5.1',
  'cuco.plug.cp1md': '2.2',
  'cuco.plug.v3': '11.1',
};

export function cumulativeEnergy(
  device: Pick<Device, 'model' | 'properties'>,
  key: string,
): boolean {
  if (nonCumulative[device.model] === key) return false;
  const siid = Number(key.split('.')[0]);
  const mode = device.properties.find(
    (p) => p.siid === siid && p.name === 'power-consumption-accumulation-way',
  );
  return !mode || (mode.status === 'ok' && (mode.value === true || mode.value === 1));
}

export function energyFactor(prop: Pick<PropertyView, 'description' | 'unit'>): number | null {
  const unit = (prop.unit ?? '').toLowerCase().replace(/[\s_]/g, '-');
  const factors: Record<string, number> = {
    kwh: 1,
    'kilowatt-hour': 1,
    'kilowatt-hours': 1,
    wh: 0.001,
    'watt-hour': 0.001,
    'watt-hours': 0.001,
    'milliwatt-hour': 0.000001,
    joule: 1 / 3_600_000,
    j: 1 / 3_600_000,
  };

  const declared = prop.description.match(
    /(?:单位\s*[:：]?\s*|unit\s*[:：]\s*)(\d+(?:[.,]\d+)?)\s*(k?wh)\b/i,
  );
  if (declared) {
    const scale = Number(declared[1].replace(',', '.'));
    return Number.isFinite(scale) && scale > 0 ? scale * factors[declared[2].toLowerCase()] : null;
  }
  return factors[unit] ?? null;
}

export interface MeterReading {
  key: string;
  label: string;
  value: number | null;
  unit: string;
  stale: boolean;
}

export function meterReading(
  p: PropertyView,
  device?: Pick<Device, 'model' | 'properties'>,
): MeterReading | null {
  const name = measurementName(p.name);
  if (
    !p.access.includes('read') ||
    p.format === 'bool' ||
    p.values?.length ||
    /battery|threshold|limit|protect|alarm|电池|阈值|保护|告警/.test(name + ' ' + p.description)
  )
    return null;
  const unit = (p.unit ?? '').toLowerCase();
  let label: string,
    displayUnit: string,
    factor = 1;
  if (['electric-power', 'power', 'power-load', 'active-power'].includes(name)) {
    if (!['watt', 'watts', 'w', 'kilowatt', 'kw'].includes(unit)) return null;
    label = '当前功率';
    displayUnit = 'W';
    if (['kilowatt', 'kw'].includes(unit)) factor = 1000;
  } else if (['voltage', 'electric-voltage', 'input-voltage', 'rms-voltage'].includes(name)) {
    if (!['volt', 'volts', 'v', 'millivolt', 'mv'].includes(unit)) return null;
    label = '电压';
    displayUnit = 'V';
    if (['millivolt', 'mv'].includes(unit)) factor = 0.001;
  } else if (['electric-current', 'current', 'input-current', 'rms-current'].includes(name)) {
    if (!['ampere', 'amp', 'amps', 'a', 'milliampere', 'ma'].includes(unit)) return null;
    label = '电流';
    displayUnit = 'A';
    if (['milliampere', 'ma'].includes(unit)) factor = 0.001;
  } else if (
    [
      'power-consumption',
      'electric-energy',
      'energy-consumption',
      'total-energy',
      'electricity',
      'total-electricity',
    ].includes(name)
  ) {
    if (device && !cumulativeEnergy(device, p.key)) return null;
    const scale = energyFactor(p);
    if (scale === null) return null;
    label = '累计用电';
    displayUnit = '度';
    factor = scale;
  } else return null;
  const value =
    finite(p.value) && p.value >= 0 && p.status !== 'unavailable' ? p.value * factor : null;
  return {
    key: p.key,
    label,
    unit: displayUnit,
    value: value !== null && Number.isFinite(value) ? value : null,
    stale: p.status !== 'ok',
  };
}
