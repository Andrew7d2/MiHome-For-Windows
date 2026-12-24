import { UserVisibleError } from '../shared/errors';
import type { MijiaClient, PropertyResult } from './protocol';
import { deviceListEntry } from './device-state';
import { validatePropertyValue } from './protocol/spec';

export function resolveSavedCameraPosition(value: unknown): number {
  if (typeof value !== 'string' || !value || value.length > 65536)
    throw new UserVisibleError('暂时无法读取米家保存的位置，请刷新后重试。');
  let raw: unknown;
  try {
    raw = JSON.parse(value);
  } catch {
    throw new UserVisibleError('米家保存的位置格式暂不支持，请在米家检查默认位置。');
  }
  if (!Array.isArray(raw) || raw.length > 64)
    throw new UserVisibleError('米家保存的位置格式暂不支持，请在米家检查默认位置。');
  if (!raw.length)
    throw new UserVisibleError('这台摄像头尚未读取到保存的位置，请先在米家保存默认位置。');
  const ids = new Set<number>();
  const entries = raw.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry))
      throw new UserVisibleError('米家保存的位置格式暂不支持，请在米家检查默认位置。');
    const item = entry as Record<string, unknown>;
    if (
      typeof item.idx !== 'number' ||
      !Number.isSafeInteger(item.idx) ||
      item.idx < 0 ||
      item.idx > 64 ||
      ids.has(item.idx)
    )
      throw new UserVisibleError('米家保存的位置标识无效，请在米家检查默认位置。');
    ids.add(item.idx);
    const name = typeof item.name === 'string' ? item.name.trim().toLowerCase() : '';
    return {
      id: item.idx,
      isDefault:
        item.isDefault === true ||
        item.is_default === true ||
        [
          '默认',
          '默认位置',
          '看家位置',
          '默认看家位置',
          'default',
          'default position',
          'home',
          'home position',
        ].includes(name),
    };
  });
  const defaults = entries.filter((entry) => entry.isDefault);
  if (defaults.length === 1) return defaults[0].id;
  if (!defaults.length && entries.length === 1) return entries[0].id;
  throw new UserVisibleError(
    '米家保存了多个位置，无法确认默认位置，请检查默认标记或将目标命名为「默认位置」。',
  );
}

export async function restoreSavedCameraPosition(
  client: MijiaClient,
  did: string,
  homeId: string,
  context: { signal: AbortSignal; assertCurrent: () => void },
): Promise<void> {
  const current = () => {
    if (context.signal.aborted) throw new UserVisibleError('观看已取消。');
    context.assertCurrent();
  };
  current();
  const homes = await client.listHomes();
  current();
  if (!homeId || !homes.some((home) => home.id === homeId))
    throw new UserVisibleError('家庭授权已变化，请重新打开摄像头。');
  const rows = await client.listDevices(homeId);
  current();
  const matches = rows.filter((device) => device.did === did && device.homeId === homeId);
  const raw = matches[0];
  if (matches.length !== 1 || !raw.online || deviceListEntry(raw).kind !== 'camera')
    throw new UserVisibleError('摄像头离线或家庭已变化，请重新打开。');
  const spec = await client.getSpec(raw);
  current();
  if (spec.model !== raw.model) throw new UserVisibleError('摄像头规格已变化，请重新打开。');
  const pairs = spec.properties
    .filter((p) => p.name === 'fav-area' && p.format === 'string' && p.access.includes('read'))
    .flatMap((saved) =>
      spec.properties
        .filter(
          (p) =>
            p.siid === saved.siid && p.name === 'active-fav-area' && p.access.includes('write'),
        )
        .map((active) => ({ saved, active })),
    );
  if (pairs.length !== 1) throw new UserVisibleError('这台摄像头暂未提供米家保存位置的跳转功能。');
  const { saved, active } = pairs[0];
  const power = spec.properties.filter(
    (p) =>
      p.name === 'on' &&
      p.access.includes('read') &&
      ((p.siid === 2 && p.piid === 1) || (raw.model === 'isa.camera.cw501d' && p.siid === 19)),
  );
  const properties = [saved, ...power];
  const results = await client.readProperties(
    properties.map((p) => ({ did, siid: p.siid, piid: p.piid })),
  );
  current();
  const read = (siid: number, piid: number): PropertyResult => {
    const values = results.filter((p) => p.did === did && p.siid === siid && p.piid === piid);
    if (values.length !== 1 || values[0].code !== 0)
      throw new UserVisibleError('暂时无法确认摄像头保存的位置，请刷新后重试。');
    return values[0];
  };
  for (const p of power) {
    const value = read(p.siid, p.piid).value;
    if (value !== true && value !== 1)
      throw new UserVisibleError('摄像头或镜头已关闭，请先打开后再恢复位置。');
  }
  const id = resolveSavedCameraPosition(read(saved.siid, saved.piid).value);
  validatePropertyValue(active, id);
  current();
  // 保存位置只触发一次，发送前再次核对观看会话。
  await client.writeScheduledProperty({ did, siid: active.siid, piid: active.piid }, id, active, {
    signal: context.signal,
    beforeWrite: current,
  });
  current();
}
