import type { Device } from './types';

export interface CommunicationDiagnostic {
  route: 'LAN' | 'Cloud' | 'unknown';
  respondedAt?: number;
  error?: string;
}
const publicName = (value?: string) =>
  value &&
  /^[a-z0-9._%-]{1,96}$/i.test(value) &&
  !/(?:token|cookie|password|pass_o|s?security|authorization|secret|private.key|device.key)|[a-z0-9]{32,}/i.test(
    value,
  )
    ? value
    : undefined;
export function deviceDiagnostic(device: Device, communication?: CommunicationDiagnostic) {
  return {
    format: 'MiHome-Windows-diagnostic-v1',
    createdAt: Date.now(),
    model: publicName(device.model) ?? 'unknown',
    kind: device.kind,
    online: device.online,
    specIssue: device.specIssue,
    communication: communication
      ? {
          route: communication.route,
          respondedAt: communication.respondedAt,
          error: [
            'auth',
            'network',
            'timeout',
            'device',
            'response',
            'unsupported',
            'validation',
          ].includes(communication.error ?? '')
            ? communication.error
            : communication.error
              ? 'unknown'
              : undefined,
        }
      : { route: 'unknown' as const },
    properties: device.properties.map((p) => ({
      siid: p.siid,
      piid: p.piid,
      name: publicName(p.name),
      service: publicName(p.service),
      access: p.access,
      format: publicName(p.format) ?? 'unknown',
      unit: publicName(p.unit),
      status: p.status,
      updatedAt: p.updatedAt,
    })),
    actions: device.actions.map((a) => ({
      siid: a.siid,
      aiid: a.aiid,
      name: publicName(a.name),
      in: a.in,
      out: a.out,
    })),
  };
}
export type DeviceDiagnostic = ReturnType<typeof deviceDiagnostic>;
