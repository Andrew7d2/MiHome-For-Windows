import { UserVisibleError } from '../shared/errors';
import { dialog, type BrowserWindow } from 'electron';
import { readFile, writeFile, stat } from 'node:fs/promises';
import type { HomeService } from './service';
import { environmentCsv, energyCsv } from '../shared/data-export';
import { historyArchive, restoreHistoryArchive } from './history-archive';

export async function dataFile(
  service: HomeService,
  window: BrowserWindow,
  operation: unknown,
  days: unknown = 30,
): Promise<boolean> {
  if (
    typeof operation !== 'string' ||
    !['environment', 'energy', 'backup-history', 'restore-history'].includes(operation) ||
    typeof days !== 'number' ||
    ![1, 30, 400].includes(days)
  )
    throw new UserVisibleError('导出请求无效');
  const snapshot = structuredClone(service.snapshot);
  if (snapshot.mode !== 'live' || !snapshot.account || !snapshot.homeId)
    throw new UserVisibleError('请先连接家庭');
  const scope = service.store.scope(snapshot.account.id, snapshot.homeId);
  const check = () => {
    if (
      service.snapshot.mode !== 'live' ||
      scope !== service.store.scope(service.snapshot.account?.id ?? '', service.snapshot.homeId)
    )
      throw new UserVisibleError('账号或家庭已切换，请重新操作。');
  };
  if (operation === 'restore-history') {
    const result = await dialog.showOpenDialog(window, {
      title: '恢复当前家庭历史',
      properties: ['openFile'],
      filters: [{ name: '历史备份', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePaths[0]) return false;
    check();
    if ((await stat(result.filePaths[0])).size > 64 * 1024 * 1024)
      throw new UserVisibleError('历史文件过大');
    const bytes = await readFile(result.filePaths[0]);
    if (bytes.length > 64 * 1024 * 1024) throw new UserVisibleError('历史文件过大');
    await restoreHistoryArchive(service.store, scope, JSON.parse(bytes.toString('utf8')), check);
    check();
    service.notice('历史已恢复', '已合并有效记录，重复记录不会重复计入。');
    return true;
  }
  let content: string;
  if (operation === 'backup-history')
    content = JSON.stringify(await historyArchive(service.store, scope));
  else if (operation === 'environment')
    content = environmentCsv(snapshot, await service.history(30));
  else {
    const [daily, history] = await Promise.all([service.energyHistory(400), service.history(400)]);
    content = energyCsv(snapshot, daily, history, Number(days));
  }
  check();
  const extension = operation === 'backup-history' ? 'json' : 'csv';
  const result = await dialog.showSaveDialog(window, {
    title: operation === 'backup-history' ? '备份当前家庭历史' : '导出历史数据',
    defaultPath: `MiHome-Windows-${operation}.${extension}`,
    filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
  });
  if (result.canceled || !result.filePath) return false;
  check();
  await writeFile(result.filePath, content, { mode: 0o600 });
  return true;
}
