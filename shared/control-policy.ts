import type { ActionView, DeviceKind, PropertyView } from './types';

type Named = { name: string; description: string };

const maintenancePart = /filter|brush|mop|consumable|滤芯|滤网|主刷|边刷|拖布|耗材/i;
const telemetry =
  /life|remain|left|used|usage|runtime|(?:work(?:ing)?|running|total|elapsed)[- ]?(?:time|hours?|duration)|寿命|剩余|已用|已使用|累计.*(?:时间|时长|小时)|(?:使用|运行)(?:时间|时长|小时)/i;

/* 耗材寿命和电池读数禁止编辑。 */
export function isReadOnlyTelemetry(p: Named): boolean {
  const name = `${p.name} ${p.description}`;
  return (
    (maintenancePart.test(name) && (telemetry.test(name) || /reset|清零|重置|复位/i.test(name))) ||
    /^(battery(-level|-percentage|-status|-voltage|-state|-temperature)?|charging-state|low-battery)$/.test(
      p.name,
    ) ||
    /电池(电量|电压|状态|温度)|剩余电量/.test(p.description)
  );
}

export function canEditProperty(p: PropertyView): boolean {
  return p.access.includes('write') && !isReadOnlyTelemetry(p);
}

export function isPrimaryControl(p: PropertyView): boolean {
  return (
    canEditProperty(p) &&
    /^(on(-\d+)?|power|switch(-\d+)?|switch-status|on-off|brightness|color-temperature|target-temperature|target-humidity|relative-humidity-target|fan-level|fan-speed|speed-level|target-position|volume|mute|mode|swing-mode|horizontal-swing|vertical-swing)$/.test(
      p.name,
    )
  );
}

/* 仅连续可调属性使用滑块。 */
export function supportsSlider(p: PropertyView): boolean {
  const [min, max, step] = p.range ?? [];
  return (
    canEditProperty(p) &&
    !p.values?.length &&
    /^(u?int(8|16|32)|float|double)$/.test(p.format) &&
    /^(brightness|color-temperature|target-temperature|target-humidity|relative-humidity-target|fan-level|fan-speed|speed-level|target-position|volume)$/.test(
      p.name,
    ) &&
    Number.isFinite(min) &&
    Number.isFinite(max) &&
    max > min &&
    max - min <= 1_000_000 &&
    (step === undefined || (Number.isFinite(step) && step > 0 && step <= max - min))
  );
}

export function isMaintenanceReset(
  a: Named & { siid?: number },
  properties: PropertyView[] = [],
): boolean {
  const name = `${a.name} ${a.description}`;
  return (
    /reset|清零|重置|复位/i.test(name) &&
    (maintenancePart.test(name) ||
      properties.some((p) => p.siid === a.siid && isReadOnlyTelemetry(p)))
  );
}

export function isReadOnlyAction(a: ActionView, properties: PropertyView[]): boolean {
  return (
    isMaintenanceReset(a, properties) ||
    a.in.some((id) =>
      properties.some((p) => p.siid === a.siid && p.piid === id && isReadOnlyTelemetry(p)),
    )
  );
}

export function isPrimaryAction(kind: DeviceKind, a: ActionView): boolean {
  if (kind === 'vacuum')
    return /^(start-sweep|start-clean|stop-sweeping|stop-clean|pause|start-charge|charge|return-home)$/.test(
      a.name,
    );
  if (kind === 'speaker')
    return (
      a.in.length === 0 &&
      /^(play(-music)?|pause(-music)?|stop|next(-track|-song)?|previous(-track|-song)?|prev)$/.test(
        a.name,
      )
    );
  if (kind === 'washer') return /^(pause|stop-wash|stop-washing)$/.test(a.name);
  return false;
}
