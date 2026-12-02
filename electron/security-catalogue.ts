import { classifyDevice } from '../shared/analytics';
import type { SecurityCamera } from '../shared/types';
import type { MijiaClient } from './protocol';
import { publicCameraSpec } from './camera-public-spec';
import { deviceListEntry, projectDeviceState, type DeviceReadState } from './device-state';

export async function securityCatalogue(client: MijiaClient, check: () => void) {
  const homes = await client.listHomes();
  check();
  const groups = await Promise.allSettled(
    homes.map(async (home) => {
      const rows = await client.listDevices(home.id);
      check();
      return Promise.all(
        rows
          .filter((d) => classifyDevice(d.model) === 'camera')
          .map(async (raw): Promise<SecurityCamera> => {
            let camera = deviceListEntry(raw);
            try {
              const spec = publicCameraSpec(await client.getSpec(raw));
              check();
              const queries = spec.properties
                .filter(
                  (p) =>
                    p.siid === 2 &&
                    p.piid === 1 &&
                    p.name === 'on' &&
                    p.access.includes('read') &&
                    raw.online,
                )
                .map((p) => ({ did: raw.did, siid: p.siid, piid: p.piid }));
              const read: DeviceReadState = queries.length
                ? { status: 'received', results: await client.readProperties(queries) }
                : { status: 'skipped' };
              camera = projectDeviceState(camera, spec, read, Date.now());
            } catch {
              // 状态读取失败仍保留云端目录信息。
            }
            check();
            return { ...camera, homeName: home.name, cameraLocal: client.isCameraLocal?.(raw.did) };
          }),
      );
    }),
  );
  check();
  return {
    cameras: groups.flatMap((group) => (group.status === 'fulfilled' ? group.value : [])),
    failures: groups.flatMap((group, index) =>
      group.status === 'rejected' ? [{ id: homes[index].id, name: homes[index].name }] : [],
    ),
  };
}
