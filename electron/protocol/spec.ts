// SPDX-License-Identifier: GPL-3.0-or-later
import { array, object, text } from './transport';
import { energyFactor } from '../../shared/meter';
import { ENERGY_MODELS } from '../../shared/energy-sources';
import {
  ProtocolError,
  type DeviceSpec,
  type SpecProperty,
  type PropertyValue,
  type EnergySource,
  type EnergyPoint,
} from './types';

export function positiveId(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0)
    throw new ProtocolError('设备功能标识无效，请刷新设备。', 'validation');
  return value;
}
export function identifier(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 160 || /[\x00-\x20;]/.test(value))
    throw new ProtocolError('设备或家庭标识无效。', 'validation');
  return value;
}
export function numericIdentifier(value: string): number {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw new ProtocolError('家庭标识格式不支持。', 'validation');
  return Number(value);
}
function urnName(value: unknown): string {
  return text(value).split(':')[3] || '';
}
function description(value: Record<string, unknown>, fallback: string): string {
  const comment = text(value.comment),
    description = text(value.description);
  return (
    [comment, description].find((label) => /\p{Script=Han}/u.test(label)) ||
    comment ||
    description ||
    fallback
  );
}
export function normalizeSpec(raw: unknown, model: string, specType: string): DeviceSpec {
  const data = object(raw);
  const properties: DeviceSpec['properties'] = [],
    actions: DeviceSpec['actions'] = [],
    events: NonNullable<DeviceSpec['events']> = [];
  if (data.type !== undefined && data.type !== specType)
    throw new ProtocolError('设备规格与设备类型不一致。', 'response');
  const keys = new Set<string>();
  const eventKeys = new Set<string>();
  for (const source of array(data.services)) {
    const service = object(source);
    const siid = positiveId(service.iid);
    const name = urnName(service.type);
    if (name === 'device-information') continue;
    const serviceDescription = description(service, name);
    for (const sourceProp of array(service.properties ?? [])) {
      const prop = object(sourceProp);
      const piid = positiveId(prop.iid);
      const propName = urnName(prop.type);
      const key = `${siid}.${piid}`;
      if (keys.has(key)) throw new ProtocolError('设备规格包含重复功能标识。', 'response');
      keys.add(key);
      const item: SpecProperty = {
        key,
        siid,
        piid,
        name: propName,
        description: description(prop, propName),
        service: name,
        serviceDescription,
        format: text(prop.format),
        access: array(prop.access ?? []).filter(
          (v): v is string => typeof v === 'string' && ['read', 'write', 'notify'].includes(v),
        ),
      };
      if (typeof prop.unit === 'string') item.unit = prop.unit;
      if (Array.isArray(prop['value-range'])) {
        const range = prop['value-range'];
        if (
          range.length < 2 ||
          range.length > 3 ||
          range.some((v) => typeof v !== 'number' || !Number.isFinite(v)) ||
          Number(range[0]) > Number(range[1]) ||
          (range.length === 3 && Number(range[2]) <= 0)
        )
          throw new ProtocolError('设备规格中的数值范围异常。', 'response');
        item.range = range as number[];
      }
      if (Array.isArray(prop['value-list']))
        item.values = prop['value-list'].map((v) => {
          const entry = object(v);
          if (typeof entry.value !== 'number' || !Number.isFinite(entry.value))
            throw new ProtocolError('设备枚举值格式异常。', 'response');
          return { value: entry.value, description: description(entry, String(entry.value)) };
        });
      properties.push(item);
    }
    for (const sourceEvent of array(service.events ?? [])) {
      const event = object(sourceEvent);
      const eiid = positiveId(event.iid);
      const key = `${siid}.${eiid}`;
      if (eventKeys.has(key)) throw new ProtocolError('设备规格包含重复事件标识。', 'response');
      eventKeys.add(key);
      const eventName = urnName(event.type);
      events.push({
        siid,
        eiid,
        name: eventName,
        description: description(event, eventName),
        service: name,
        serviceDescription,
        arguments: array(event.arguments ?? []).map(positiveId),
      });
    }
    for (const sourceAction of array(service.actions ?? [])) {
      const action = object(sourceAction);
      const aiid = positiveId(action.iid);
      const actionName = urnName(action.type);
      actions.push({
        siid,
        aiid,
        name: actionName,
        description: description(action, actionName),
        service: name,
        serviceDescription,
        in: array(action.in ?? []).map(positiveId),
        out: array(action.out ?? []).map(positiveId),
      });
    }
  }
  return {
    model,
    specType,
    description: description(data, model),
    properties,
    actions,
    ...(events.length ? { events } : {}),
  };
}

/* 写入前严格校验类型、范围和步长。 */
export function validatePropertyValue(
  prop: SpecProperty,
  value: unknown,
  requireWrite = true,
): PropertyValue {
  if (requireWrite && !prop.access.includes('write'))
    throw new ProtocolError('此设备属性不可写入。', 'validation');
  if (prop.format === 'bool') {
    if (typeof value !== 'boolean') throw new ProtocolError('请选择有效的开关状态。', 'validation');
  } else if (prop.format === 'string') {
    if (typeof value !== 'string' || value.length > 8192)
      throw new ProtocolError('文本属性格式或长度无效。', 'validation');
  } else if (
    ['float', 'double'].includes(prop.format) ||
    /^(u?int)(8|16|32|64)?$/.test(prop.format)
  ) {
    if (typeof value !== 'number' || !Number.isFinite(value))
      throw new ProtocolError('请输入有效数值。', 'validation');
    if (!['float', 'double'].includes(prop.format)) {
      if (!Number.isSafeInteger(value) || (prop.format.startsWith('uint') && value < 0))
        throw new ProtocolError('请输入有效整数。', 'validation');
      const bits = Number(prop.format.match(/\d+$/)?.[0] ?? 32);
      const unsigned = prop.format.startsWith('uint');
      const minimum = unsigned ? 0 : -(2 ** (bits - 1));
      const maximum = 2 ** (unsigned ? bits : bits - 1) - 1;
      if (value < minimum || value > maximum)
        throw new ProtocolError('数值超出属性数据类型范围。', 'validation');
    }
    if (prop.range) {
      const [minimum, maximum, step] = prop.range;
      if (value < minimum || value > maximum)
        throw new ProtocolError('数值超出设备允许范围。', 'validation');
      if (
        step !== undefined &&
        Math.abs((value - minimum) / step - Math.round((value - minimum) / step)) > 1e-7
      )
        throw new ProtocolError('数值不符合设备允许的步长。', 'validation');
    }
  } else throw new ProtocolError('此属性数据类型暂不支持。', 'unsupported');
  if (prop.values?.length && !prop.values.some((entry) => entry.value === value))
    throw new ProtocolError('设备不支持所选枚举值。', 'validation');
  return value as PropertyValue;
}

export function energySource(model: string, properties: SpecProperty[]): EnergySource | undefined {
  if (Object.hasOwn(ENERGY_MODELS, model)) return { ...ENERGY_MODELS[model] };
  for (const prop of properties) {
    if (
      !['power-consumption', 'electric-energy', 'energy-consumption'].includes(prop.name) ||
      !prop.access.includes('read')
    )
      continue;
    const factor = energyFactor(prop);
    if (factor !== null) return { key: prop.key, dataType: 'stat_day_v3', kwhFactor: factor };
  }
  return undefined;
}
export function normalizeEnergyRecords(
  raw: unknown,
  source: EnergySource,
  start: number,
  end: number,
): EnergyPoint[] {
  if (!Array.isArray(raw)) throw new ProtocolError('设备耗电记录格式异常。', 'response');
  const values = new Map<number, number>();
  const conflicts = new Set<number>();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    if (record.code !== undefined && record.code !== 0) continue;
    const at = Number(record.time) * 1000;
    if (!Number.isFinite(at) || at < start || at > end) continue;
    let value = record.value;
    if (typeof value === 'string') {
      try {
        value = JSON.parse(value);
      } catch {
        continue;
      }
    }
    if (Array.isArray(value)) value = value[0];
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      value < 0 ||
      !Number.isFinite(value * source.kwhFactor)
    )
      continue;
    const kwh = value * source.kwhFactor;
    if (values.has(at) && values.get(at) !== kwh) conflicts.add(at);
    else values.set(at, kwh);
  }
  return [...values]
    .filter(([at]) => !conflicts.has(at))
    .sort((a, b) => a[0] - b[0])
    .map(([at, kwh]) => ({ at, kwh }));
}
