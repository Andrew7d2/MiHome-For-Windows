import type { Device } from './types';

export interface CommunicationDiagnostic {
  route: 'LAN' | 'Cloud' | 'unknown';
  respondedAt?: number;
  error?: string;
}
export function deviceDiagnostic(device: Device, communication?: CommunicationDiagnostic) {
  return {
    format: 'MiHome-Windows-diagnostic-v1',
    createdAt: Date.now(),
    model: device.model,
    kind: device.kind,
    online: device.online,
    specIssue: device.specIssue,
    communication: communication ?? { route: 'unknown' as const },
    properties: device.properties.map((p) => ({
      siid: p.siid,
      piid: p.piid,
      name: p.name,
      service: p.service,
      access: p.access,
      format: p.format,
      unit: p.unit,
      status: p.status,
      updatedAt: p.updatedAt,
    })),
    actions: device.actions.map((a) => ({
      siid: a.siid,
      aiid: a.aiid,
      name: a.name,
      in: a.in,
      out: a.out,
    })),
  };
}
export type DeviceDiagnostic = ReturnType<typeof deviceDiagnostic>;
