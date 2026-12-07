import { isDeepStrictEqual } from 'node:util';
import {
  applySnapshotUpdate,
  type DeviceUpdate,
  type FullSnapshot,
  type SnapshotPatch,
  type SnapshotUpdate,
  type StateChanges,
} from '../shared/snapshot-sync';
import type { PropertyView, Snapshot } from '../shared/types';

function diff<T extends object, K extends keyof T>(
  previous: T,
  next: T,
  exclude?: K,
): StateChanges<Omit<T, K>> | undefined {
  const set: Partial<Omit<T, K>> = {};
  const unset: Exclude<keyof T, K>[] = [];
  const compared = (key: keyof T): key is Exclude<keyof T, K> => key !== exclude;
  let changed = false;
  for (const key of Object.keys(next) as (keyof T)[]) {
    if (!compared(key)) continue;
    if (!Object.hasOwn(previous, key) || !isDeepStrictEqual(previous[key], next[key])) {
      const value = next[key];
      set[key] = value !== null && typeof value === 'object' ? structuredClone(value) : value;
      changed = true;
    }
  }
  for (const key of Object.keys(previous) as (keyof T)[])
    if (compared(key) && !Object.hasOwn(next, key)) unset.push(key);
  return changed || unset.length ? { set, unset } : undefined;
}

function diffProperties(
  previous: PropertyView[],
  next: PropertyView[],
): DeviceUpdate['properties'] {
  if (previous.length !== next.length || next.some((item, i) => item.key !== previous[i].key))
    return { catalogue: structuredClone(next) };
  const changes = [];
  for (const [index, property] of next.entries()) {
    const result = diff<PropertyView, never>(previous[index], property);
    if (result) changes.push({ index, state: result });
  }
  return changes.length ? { changes } : undefined;
}

/* The retained renderer state is detached from mutable service objects and updated synchronously. */
export class SnapshotPublisher {
  private current?: FullSnapshot;
  private generation?: number;

  full(snapshot: Snapshot, generation: number): FullSnapshot {
    if (!this.current) this.recordFull(snapshot, generation, 0);
    return this.current!;
  }

  private recordFull(snapshot: Snapshot, generation: number, revision: number): FullSnapshot {
    this.generation = generation;
    return (this.current = { kind: 'full', revision, snapshot: structuredClone(snapshot) });
  }

  publish(snapshot: Snapshot, generation: number): SnapshotUpdate | undefined {
    const previous = this.current;
    if (!previous) return this.recordFull(snapshot, generation, 1);
    const old = previous.snapshot;
    if (
      generation !== this.generation ||
      old.mode !== snapshot.mode ||
      old.account?.id !== snapshot.account?.id ||
      old.homeId !== snapshot.homeId
    )
      return this.recordFull(snapshot, generation, previous.revision + 1);

    const fields = diff(old, snapshot, 'devices');
    let devices: SnapshotPatch['devices'];
    if (
      old.devices.length !== snapshot.devices.length ||
      snapshot.devices.some((device, index) => device.did !== old.devices[index].did)
    ) {
      devices = { catalogue: structuredClone(snapshot.devices) };
    } else {
      const changes: DeviceUpdate[] = [];
      for (const [index, device] of snapshot.devices.entries()) {
        const before = old.devices[index];
        if (isDeepStrictEqual(before, device)) continue;
        const fields = diff(before, device, 'properties');
        const properties = diffProperties(before.properties, device.properties);
        changes.push({ index, did: device.did, fields, properties });
      }
      if (changes.length) devices = { changes };
    }

    if (!devices && !fields) return undefined;
    const update: SnapshotPatch = {
      kind: 'patch',
      from: previous.revision,
      revision: previous.revision + 1,
      fields,
      devices,
    };
    this.current = applySnapshotUpdate(previous, update);
    return update;
  }
}
