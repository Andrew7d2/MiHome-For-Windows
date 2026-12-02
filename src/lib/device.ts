import { choiceLabel } from '../../shared/property-labels';
import {
  Bot,
  Cable,
  Camera,
  Home as HomeIcon,
  Lightbulb,
  PanelsTopLeft,
  Plug,
  Snowflake,
  Speaker,
  Thermometer,
  WashingMachine,
  Wind,
  ToggleLeft,
} from 'lucide-react';
import { collectSamples } from '../../shared/analytics';
import { brightnessPercent, switchValues } from '../../shared/device-ui';
import type { Device, DeviceKind, PropertyView } from '../../shared/types';

export const KIND_NAMES: Record<DeviceKind, string> = {
  light: '照明',
  climate: '空调',
  curtain: '窗帘',
  speaker: '音箱',
  camera: '摄像头',
  vacuum: '清洁',
  washer: '洗衣机',
  sensor: '传感器',
  purifier: '净化器',
  plug: '插座',
  switch: '开关',
  other: '其他',
};

export const KIND_ICONS: Record<DeviceKind, typeof HomeIcon> = {
  light: Lightbulb,
  climate: Snowflake,
  curtain: PanelsTopLeft,
  speaker: Speaker,
  camera: Camera,
  vacuum: Bot,
  washer: WashingMachine,
  sensor: Thermometer,
  purifier: Wind,
  plug: Plug,
  switch: ToggleLeft,
  other: Cable,
};

export const number = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

export const propLabel = (p: PropertyView): string => p.description || p.name;

export const displayUnit = (unit?: string): string =>
  ({
    celsius: '°C',
    'degree-celsius': '°C',
    percentage: '%',
    percent: '%',
    kelvin: 'K',
    minute: '分钟',
    minutes: '分钟',
    hour: '小时',
    hours: '小时',
    watt: 'W',
    kilowatt: 'kW',
    'microgram-per-cubic-meter': 'μg/m³',
    'milligram-per-cubic-meter': 'mg/m³',
  })[unit || ''] ||
  unit ||
  '';

export const matchingProperty = (d: Device, pattern: RegExp): PropertyView | undefined =>
  d.properties.find(
    (p) => pattern.test(p.name + ' ' + p.description) && p.status === 'ok' && p.value !== undefined,
  );

export const roomMetric = (devices: Device[], pattern: RegExp): number | null => {
  const values = collectSamples(devices, Date.now())
    .filter((p) => pattern.test(p.key))
    .map((p) => p.value);
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
};

export const formatValue = (p: PropertyView): string => {
  if (p.status === 'unavailable' || p.value === undefined || p.value === null) return '暂不可读';
  const choice = p.values?.find((x) => x.value === p.value);
  if (choice) return choiceLabel(p, choice.description);
  if (typeof p.value === 'boolean') return p.value ? '开启' : '关闭';
  if (p.name === 'brightness' && typeof p.value === 'number')
    return `${brightnessPercent(p, p.value)} %`;
  return String(p.value) + (p.unit && p.unit !== 'none' ? ` ${displayUnit(p.unit)}` : '');
};

export const powerProperty = (d: Device): PropertyView | undefined =>
  d.properties.find(
    (p) =>
      /^(on|power|switch|switch-status|on-off)$/i.test(p.name) &&
      !/indicator|night-light|alarm|backlight|指示灯|夜灯|背光/.test(
        p.service ?? p.serviceDescription ?? '',
      ) &&
      switchValues(p),
  );

export const isOn = (d: Device): boolean => {
  const p = powerProperty(d);
  if (!p || p.status !== 'ok') return false;
  const values = switchValues(p);
  return values ? p.value === values[1] || (p.format === 'bool' && p.value === 1) : false;
};

export function quickPowerValue(property: PropertyView): boolean | number | undefined {
  if (property.status !== 'ok' || !property.access.includes('write')) return undefined;
  const values = switchValues(property);
  if (!values) return undefined;
  const current =
    property.format === 'bool' && [0, 1].includes(property.value as number)
      ? Boolean(property.value)
      : property.value;
  if (!values.includes(current)) return undefined;
  try {
    const value = current === values[1] ? values[0] : values[1];
    validatedValue(property, String(value));
    return value as boolean | number;
  } catch {
    return undefined;
  }
}

export const timeString = (n: number | null): string =>
  n ? new Date(n).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : '尚未同步';

export function validatedValue(p: PropertyView, raw: string): unknown {
  if (p.format === 'bool') {
    if (!['true', 'false'].includes(raw)) throw new Error('请选择有效的开关状态');
    return raw === 'true';
  }
  if (
    ['uint8', 'uint16', 'uint32', 'int8', 'int16', 'int32', 'float', 'double'].includes(p.format) ||
    p.values
  ) {
    if (raw.trim() === '') throw new Error('请输入数值');
    const v = Number(raw);
    if (!Number.isFinite(v)) throw new Error('请输入有效数字');
    if (!['float', 'double'].includes(p.format) && !Number.isInteger(v))
      throw new Error('此属性需要整数');
    if (p.values && !p.values.some((x) => x.value === v)) throw new Error('请选择设备支持的选项');
    if (p.range) {
      const [min, max, step] = p.range;
      if (v < min || v > max) throw new Error(`数值必须在 ${min} 到 ${max} 之间`);
      if (step && Math.abs((v - min) / step - Math.round((v - min) / step)) > 0.000001)
        throw new Error(`数值步长为 ${step}`);
    }
    return v;
  }
  if (p.format === 'string') {
    if (!raw.trim()) throw new Error('请输入内容');
    return raw;
  }
  throw new Error(`暂不支持编辑 ${p.format} 类型`);
}
