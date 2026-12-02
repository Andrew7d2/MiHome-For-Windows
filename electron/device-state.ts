import type { Device, PropertyView } from '../shared/types';
import type {
  CloudDevice,
  DeviceSpec,
  PropertyResult,
  PropertyValue,
  SpecProperty,
} from './protocol';
import { classifyDevice } from '../shared/analytics';
import { isSpeakerDevice, isPlaybackState } from '../shared/speaker';
import { validatePropertyValue } from './protocol/spec';
import { isWasherStateProperty } from '../shared/washer-state';
import { miotChoiceLabel, miotLabel } from '../shared/miot-labels';
import { deviceIconUrl } from '../shared/device-icon';

const STALE_AFTER_MS = 10 * 60_000;

export type DeviceReadState =
  | { status: 'skipped' }
  | { status: 'failed' }
  | { status: 'received'; results: readonly PropertyResult[] };

export function deviceListEntry(raw: CloudDevice, previous?: Device): Device {
  return {
    ...raw,
    icon: deviceIconUrl(raw.icon) ?? deviceIconUrl(previous?.icon),
    specIssue: previous?.specIssue,
    kind: classifyDevice(raw.model, [], raw.name),
    properties: previous?.properties.map((property) => ({ ...property, status: 'stale' })) ?? [],
    actions: previous?.actions ?? [],
    nowPlaying: previous?.nowPlaying ? { ...previous.nowPlaying, stale: true } : undefined,
    specLoaded: false,
  };
}

/* 兼容布尔读数的 0/1 编码。 */
export function normalizeReadValue(property: SpecProperty, value: unknown): PropertyValue {
  const normalized =
    property.format === 'bool' && (value === 0 || value === 1) ? value === 1 : value;
  return validatePropertyValue(property, normalized, false);
}

function matchingResult(
  did: string,
  property: SpecProperty,
  results: readonly PropertyResult[],
): PropertyResult | undefined {
  return results.find(
    (result) =>
      result.did === did && result.siid === property.siid && result.piid === property.piid,
  );
}

/* 无效读数不确认控制结果。 */
export function successfulReadValues(
  did: string,
  properties: readonly SpecProperty[],
  results: readonly PropertyResult[],
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const property of properties) {
    const result = matchingResult(did, property, results);
    if (result?.code !== 0 || result.value === undefined) continue;
    try {
      values[property.key] = normalizeReadValue(property, result.value);
    } catch {}
  }
  return values;
}

export function projectDeviceState(
  previous: Device,
  spec: DeviceSpec,
  read: DeviceReadState,
  now: number,
): Device {
  const oldProperties = new Map(previous.properties.map((property) => [property.key, property]));
  const properties = spec.properties.map((property): PropertyView => {
    const view: PropertyView = {
      ...property,
      description: miotLabel('property', property.name, property.description),
      serviceDescription: property.service
        ? miotLabel('service', property.service, property.serviceDescription ?? property.service)
        : property.serviceDescription,
      ...(property.values && {
        values: property.values.map((choice) => ({
          ...choice,
          description: miotChoiceLabel(property.name, choice.description, property.service),
        })),
      }),
      status: 'unavailable',
    };
    const restoreCached = () => {
      const old = oldProperties.get(property.key);
      if (
        !old ||
        !property.access.includes('read') ||
        old.value === undefined ||
        old.status === 'unavailable' ||
        old.siid !== property.siid ||
        old.piid !== property.piid ||
        old.name !== property.name ||
        old.format !== property.format ||
        old.unit !== property.unit ||
        (old.updatedAt !== undefined &&
          (!Number.isFinite(old.updatedAt) || old.updatedAt < 0 || old.updatedAt > now))
      )
        return;
      try {
        view.value = normalizeReadValue(property, old.value);
        view.updatedAt = old.updatedAt;
        view.status = 'stale';
      } catch {}
    };
    if (read.status === 'skipped') {
      restoreCached();
      return view;
    }
    const result =
      read.status === 'received' ? matchingResult(previous.did, property, read.results) : undefined;
    if (result?.code === 0 && result.value !== undefined) {
      try {
        view.value = normalizeReadValue(property, result.value);
        view.updatedAt = result.updatedAt ?? now;
        // 洗衣状态使用读取时间，剩余时间保留采样时间。

        if (previous.kind === 'washer' && isWasherStateProperty(property.name))
          view.updatedAt = now;
        // 有效布尔回读可确认当前开关。

        view.status =
          property.format !== 'bool' &&
          !(
            isSpeakerDevice(previous) &&
            (isPlaybackState(property.name) || property.name === 'volume')
          ) &&
          now - view.updatedAt > STALE_AFTER_MS
            ? 'stale'
            : 'ok';
      } catch {}
    } else {
      restoreCached();
    }
    return view;
  });
  return {
    ...previous,
    specLoaded: true,
    kind: classifyDevice(
      previous.model,
      spec.properties.map((property) => property.service),
      previous.name,
    ),
    properties,
    actions: spec.actions.map((action) => ({
      ...action,
      description: miotLabel('action', action.name, action.description),
      serviceDescription: action.service
        ? miotLabel('service', action.service, action.serviceDescription ?? action.service)
        : action.serviceDescription,
    })),
  };
}
