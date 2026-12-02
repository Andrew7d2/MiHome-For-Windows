import type { Snapshot, Notice } from '../shared/types';

export class SyncNotifications {
  private scope = '';
  private errors = new Map<string, number>();
  private failed = false;

  update(
    snapshot: Snapshot,
    error?: unknown,
    now = Date.now(),
  ): Pick<Notice, 'title' | 'body' | 'level'> | undefined {
    const scope = JSON.stringify([snapshot.mode, snapshot.account?.id, snapshot.homeId]);
    if (scope !== this.scope) {
      this.scope = scope;
      this.errors.clear();
      this.failed = false;
    }
    if (snapshot.mode !== 'live') return;
    if (error) {
      const kind = (error as { kind?: string })?.kind ?? 'network';
      if (kind === 'cancelled') return;
      this.failed = true;
      const last = this.errors.get(kind);
      if (last !== undefined && now >= last && now - last < 30 * 60_000) return;
      this.errors.set(kind, now);
      return {
        title: '自动同步失败',
        body: snapshot.syncError ?? '已保留上次读数，连接恢复后会重试。',
        level: 'warning',
      };
    }
    if (this.failed && snapshot.syncStatus === 'ready') {
      this.failed = false;
      this.errors.clear();
      return { title: '同步已恢复', body: '家庭和设备状态已更新。', level: 'info' };
    }
  }
}
