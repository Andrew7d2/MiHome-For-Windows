// SPDX-License-Identifier: GPL-3.0-or-later
import { UserVisibleError } from '../../shared/errors';
/* 凭据仅限主进程，禁止传入 IPC。 */
export interface AuthSession {
  userId: string;
  cUserId: string;
  ssecurity: string;
  serviceToken: string;
  passToken?: string;
  psecurity?: string;
  nonce?: string;
  deviceId: string;
  pass_o: string;
  ua: string;
  expireTime: number;
  saveTime: number;
}
export interface CloudRoom {
  id: string;
  name: string;
  dids: string[];
}
export interface CloudHome {
  id: string;
  name: string;
  uid: string;
  dids: string[];
  rooms: CloudRoom[];
}
export interface CloudDevice {
  icon?: string;
  did: string;
  name: string;
  model: string;
  specType?: string;
  online: boolean;
  homeId: string;
  roomId?: string;
  roomName: string;
  shared: boolean;
}
export type PropertyValue = boolean | number | string;
export interface SpecProperty {
  key: string;
  siid: number;
  piid: number;
  name: string;
  description: string;
  service: string;
  serviceDescription: string;
  format: string;
  access: string[];
  unit?: string;
  range?: number[];
  values?: { value: number; description: string }[];
}
export interface SpecAction {
  siid: number;
  aiid: number;
  name: string;
  description: string;
  service: string;
  serviceDescription: string;
  in: number[];
  out: number[];
}
export interface DeviceSpec {
  model: string;
  specType: string;
  description: string;
  properties: SpecProperty[];
  actions: SpecAction[];
  events?: SpecEvent[];
}
export interface SpecEvent {
  siid: number;
  eiid: number;
  name: string;
  description: string;
  service: string;
  serviceDescription: string;
  arguments: number[];
}
export interface PropertyQuery {
  did: string;
  siid: number;
  piid: number;
}
export interface PropertyResult extends PropertyQuery {
  code: number;
  value?: PropertyValue;
  updatedAt?: number;
}
export interface ActionQuery {
  did: string;
  siid: number;
  aiid: number;
}
export interface CommandResult {
  status: 'confirmed' | 'accepted';
  code: 0 | 1;
}
export interface CloudScene {
  id: string;
  homeId: string;
  name: string;
}
export interface StatisticsQuery {
  did: string;
  key: string;
  data_type:
    'stat_hour_v3' | 'stat_day_v3' | 'stat_week_v3' | 'stat_month_v3' | 'stat_day' | 'stat_hour';
  time_start: number;
  time_end: number;
  limit: number;
}
export interface EnergySource {
  key: string;
  dataType: StatisticsQuery['data_type'];
  kwhFactor: number;
}
export interface EnergyPoint {
  at: number;
  kwh: number;
}
export interface PropertyHistoryQuery extends PropertyQuery {
  start: number;
  end: number;
  budgetMs?: number;
}
export interface PropertyHistoryPoint {
  at: number;
  value: PropertyValue;
}
export type BleDoorHistoryQuery = Pick<PropertyHistoryQuery, 'did' | 'start' | 'end' | 'budgetMs'>;
export interface EventHistoryQuery extends Omit<PropertyHistoryQuery, 'piid'> {
  eiid: number;
}
export interface EventHistoryPoint {
  at: number;
}
export interface EventHistoryPage {
  records: EventHistoryPoint[];
  truncated: boolean;
}
export type QrBegin =
  { status: 'waiting'; loginUrl: string; expiresAt: number } | { status: 'authenticated' };
export type QrPoll = { status: 'waiting' | 'authenticated' | 'expired' };
export class ProtocolError extends UserVisibleError {
  constructor(
    message: string,
    public readonly kind:
      | 'auth'
      | 'network'
      | 'timeout'
      | 'response'
      | 'unsupported'
      | 'validation'
      | 'device'
      | 'cancelled',
    public readonly code?: number,
  ) {
    super(message);
    this.name = 'ProtocolError';
  }
}
