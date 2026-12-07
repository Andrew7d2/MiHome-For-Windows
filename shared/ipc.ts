import type { Bridge } from './types';
import type { FullSnapshot } from './snapshot-sync';

export const IPC_REQUEST = 'mihome';
export const SNAPSHOT_UPDATE = 'snapshot-update';
type Subscription = 'onSnapshot' | 'onSnapshotUpdate' | 'onOpenMessages' | 'onWindowHidden';
export type IpcMethod = Exclude<keyof Bridge, Subscription | 'readSnapshot'>;
export type IpcArgs<M extends IpcMethod> = Parameters<NonNullable<Bridge[M]>>;
export type IpcResult<M extends IpcMethod> = M extends 'bootstrap'
  ? FullSnapshot
  : Awaited<ReturnType<NonNullable<Bridge[M]>>>;
