import {
  applySnapshotUpdate,
  type FullSnapshot,
  type SnapshotUpdate,
} from '../../shared/snapshot-sync';
import type { Snapshot } from '../../shared/types';

interface SnapshotSource {
  readSnapshot(): Promise<FullSnapshot>;
  onSnapshotUpdate(listener: (update: SnapshotUpdate) => void): () => void;
}

export function connectSnapshot(
  source: SnapshotSource,
  receive: (snapshot: Snapshot) => void,
  fail: (error: unknown) => void,
  ready: () => void,
): () => void {
  let current: FullSnapshot | undefined;
  let highestSeen = 0;
  let recovering = false;
  let disposed = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;

  function apply(update: SnapshotUpdate) {
    if (disposed) return;
    highestSeen = Math.max(highestSeen, update.revision);
    const result = applySnapshotUpdate(current, update);
    if (!result) {
      recover();
      return;
    }
    if (result === current) return;
    current = result;
    if (current.revision >= highestSeen) {
      clearTimeout(retry);
      failures = 0;
    }
    receive(result.snapshot);
  }

  function recover() {
    if (disposed || recovering) return;
    recovering = true;
    const expected = highestSeen;
    void source
      .readSnapshot()
      .then((frame) => {
        if (frame?.kind !== 'full' || !Number.isSafeInteger(frame.revision) || !frame.snapshot)
          throw new Error('无法读取当前家庭状态。');
        apply(frame);
      })
      .catch((error: unknown) => {
        if (!disposed && !current) fail(error);
      })
      .finally(() => {
        recovering = false;
        if (disposed) return;
        ready();
        // A new gap can arrive while the reply is in flight.
        if (current && current.revision >= highestSeen) return;
        if (highestSeen > expected) recover();
        else if (highestSeen && failures < 3) {
          clearTimeout(retry);
          retry = setTimeout(recover, 250 * ++failures);
        }
      });
  }

  const unsubscribe = source.onSnapshotUpdate(apply);
  recover();
  return () => {
    disposed = true;
    clearTimeout(retry);
    unsubscribe();
  };
}
