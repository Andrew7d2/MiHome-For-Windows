import { dayStart, ENERGY_DAY_MS, mergeDailyEnergy } from '../shared/energy';
import type { DailyEnergyPoint, Device } from '../shared/types';
import { energySource } from './protocol/spec';
import { ProtocolError, type DeviceSpec, type MijiaClient } from './protocol';

const cache = new WeakMap<
  MijiaClient,
  Map<string, { at: number; ttl: number; points: DailyEnergyPoint[] }>
>();
const inFlight = new WeakMap<MijiaClient, Map<string, Promise<DailyEnergyPoint[]>>>();

export async function cloudDailyEnergy(
  client: MijiaClient,
  devices: Device[],
  specs: Map<string, DeviceSpec>,
  days: number,
  now = Date.now(),
): Promise<DailyEnergyPoint[]> {
  if (!Number.isInteger(days) || days < 1 || days > 400)
    throw new ProtocolError('用电历史范围无效。', 'validation');
  const account = client.accountKey();
  if (!account) return [];
  const tasks = devices.flatMap((device) => {
    const spec = specs.get(device.did);
    return spec && energySource(device.model, spec.properties) ? [{ device, spec }] : [];
  });
  const key = JSON.stringify([
    account,
    days,
    dayStart(now),
    tasks.map(({ device, spec }) => [
      device.did,
      device.homeId,
      device.model,
      energySource(device.model, spec.properties),
    ]),
  ]);
  let entries = cache.get(client);
  if (!entries) cache.set(client, (entries = new Map()));
  const saved = entries.get(key);
  if (saved && now >= saved.at && now - saved.at < saved.ttl) return structuredClone(saved.points);
  let active = inFlight.get(client);
  if (!active) inFlight.set(client, (active = new Map()));
  const current = active.get(key);
  if (current) return structuredClone(await current);
  const work = (async () => {
    const points: DailyEnergyPoint[] = [];
    const start = new Date(dayStart(now));
    start.setDate(start.getDate() - days + 1);
    const from = Math.max(start.getTime(), now - 400 * ENERGY_DAY_MS);
    let failures = 0;
    let cursor = 0;
    await Promise.all(
      Array.from({ length: Math.min(3, tasks.length) }, async () => {
        while (cursor < tasks.length) {
          if (client.accountKey() !== account) throw new ProtocolError('账号已切换', 'cancelled');
          const { device, spec } = tasks[cursor++];
          try {
            const rows = await client.getEnergyHistory(device, spec, from, now, 10_000);
            for (const row of rows) points.push({ ...row, did: device.did, source: 'cloud' });
          } catch (error) {
            if (error instanceof ProtocolError && ['auth', 'cancelled'].includes(error.kind))
              throw error;
            failures++;
          }
        }
      }),
    );
    if (client.accountKey() !== account) return [];
    const result = mergeDailyEnergy(points, now);

    entries!.set(key, { at: now, ttl: failures ? 30_000 : 5 * 60_000, points: result });
    while (entries!.size > 8) entries!.delete(entries!.keys().next().value!);
    return result;
  })();
  active.set(key, work);
  try {
    return structuredClone(await work);
  } finally {
    if (active.get(key) === work) active.delete(key);
  }
}
