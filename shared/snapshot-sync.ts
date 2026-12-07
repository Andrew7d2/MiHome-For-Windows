import type { Device, PropertyView, Snapshot } from './types';

export interface StateChanges<T> {
  set: Partial<T>;
  unset: (keyof T)[];
}

type SnapshotFields = Omit<Snapshot, 'devices'>;
type DeviceFields = Omit<Device, 'properties'>;

export interface FullSnapshot {
  kind: 'full';
  revision: number;
  snapshot: Snapshot;
}

export interface DeviceUpdate {
  index: number;
  did: string;
  fields?: StateChanges<DeviceFields>;
  properties?:
    | { catalogue: PropertyView[] }
    | { changes: { index: number; state: StateChanges<PropertyView> }[] };
}

export interface SnapshotPatch {
  kind: 'patch';
  from: number;
  revision: number;
  fields?: StateChanges<SnapshotFields>;
  devices?: { catalogue: Device[] } | { changes: DeviceUpdate[] };
}

export type SnapshotUpdate = FullSnapshot | SnapshotPatch;

function applyChanges<T>(value: T, changes: StateChanges<T>): T {
  const next = { ...value, ...changes.set };
  for (const key of changes.unset) delete next[key];
  return next;
}

export function applySnapshotUpdate(
  current: FullSnapshot | undefined,
  update: SnapshotUpdate,
): FullSnapshot | undefined {
  if (current && current.revision >= update.revision) return current;
  if (update.kind === 'full') return update;
  if (!current || current.revision !== update.from || update.revision !== update.from + 1)
    return undefined;

  let devices = current.snapshot.devices;
  if (update.devices && 'catalogue' in update.devices) {
    devices = update.devices.catalogue;
  } else if (update.devices) {
    devices = devices.slice();
    for (const change of update.devices.changes) {
      const previous = devices[change.index];
      if (!previous || previous.did !== change.did) return undefined;
      const device = change.fields
        ? applyChanges<Device>(previous, change.fields)
        : { ...previous };
      if (change.properties) {
        if ('catalogue' in change.properties) {
          device.properties = change.properties.catalogue;
        } else {
          device.properties = device.properties.slice();
          for (const property of change.properties.changes) {
            const previous = device.properties[property.index];
            if (!previous) return undefined;
            device.properties[property.index] = applyChanges(previous, property.state);
          }
        }
      }
      devices[change.index] = device;
    }
  }
  const snapshot = update.fields
    ? { ...applyChanges(current.snapshot, update.fields), devices }
    : { ...current.snapshot, devices };
  return { kind: 'full', revision: update.revision, snapshot };
}
