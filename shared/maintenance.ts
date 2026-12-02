import { isBattery, isConsumable } from './device-ui';
import type { Device, PropertyView } from './types';

const percentageUnit = (property: PropertyView) =>
  ['percentage', 'percent', '%'].includes(property.unit ?? '');

export function isConsumableLifespan(property: PropertyView): boolean {
  if (!isConsumable(property)) return false;
  const label = `${property.name} ${property.description}`;
  if (/time|duration|时间|时长/i.test(label)) return false;
  if (/^(second|minute|hour|day)s?$/.test(property.unit ?? '')) return false;
  return /life|寿命/i.test(label) || (percentageUnit(property) && /remain|left|剩余/i.test(label));
}

export function maintenancePercent(property: PropertyView, battery = false): number | null {
  if (
    property.status === 'unavailable' ||
    typeof property.value !== 'number' ||
    !Number.isFinite(property.value) ||
    property.value < 0 ||
    property.value > 100 ||
    property.values
  )
    return null;
  if (battery) {
    if (!isBattery(property)) return null;
    return percentageUnit(property) ||
      /^(battery|battery-level|battery-percentage)$/.test(property.name)
      ? property.value
      : null;
  }
  return isConsumableLifespan(property) ? property.value : null;
}

export function maintenanceRows(devices: Device[], battery = false) {
  return devices
    .map((device) => {
      const candidates = device.properties.filter(battery ? isBattery : isConsumable);
      const properties = battery ? candidates : candidates.filter(isConsumableLifespan);
      const charge = (property: PropertyView) => maintenancePercent(property, battery) ?? Infinity;
      return {
        device,
        candidates,
        properties: [...properties].sort((a, b) => charge(a) - charge(b)),
        percent: Math.min(...properties.map(charge)),
      };
    })
    .filter(
      ({ device, candidates }) =>
        candidates.length ||
        (battery && /sensor_switch|remote|wireless.*switch|btsw/.test(device.model)),
    )
    .sort((a, b) => a.percent - b.percent);
}
