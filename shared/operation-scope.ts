import type { Snapshot } from './types';
import { UserVisibleError } from './errors';

export function operationScope(
  snapshot: Snapshot | null,
  generation = snapshot?.scopeGeneration ?? 0,
): string {
  return JSON.stringify([snapshot?.mode, snapshot?.account?.id, snapshot?.homeId, generation]);
}

export function assertOperationScope(
  expected: string | undefined,
  snapshot: Snapshot,
  generation: number,
) {
  if (expected !== operationScope(snapshot, generation))
    throw new UserVisibleError('账号、家庭或运行模式已切换，请重新确认操作。');
}
