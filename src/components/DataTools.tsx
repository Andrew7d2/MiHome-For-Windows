import { useState } from 'react';
import { Download, Upload } from 'lucide-react';
import { bridge } from '../bridge';
import { errorMessage } from '../../shared/errors';

export function DataTools({ kind }: { kind: 'environment' | 'energy' | 'history' }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const run = async (operation: Parameters<typeof bridge.dataFile>[0], days = 30) => {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      if (await bridge.dataFile(operation, days))
        setMessage(
          operation === 'restore-history' ? '历史已合并，重新打开数据页即可查看。' : '文件已保存。',
        );
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="data-tools">
      {kind === 'history' ? (
        <>
          <button
            className="button secondary small"
            disabled={busy}
            onClick={() => void run('backup-history')}
          >
            <Download size={15} />
            备份历史
          </button>
          <button
            className="button secondary small"
            disabled={busy}
            onClick={() => void run('restore-history')}
          >
            <Upload size={15} />
            恢复历史
          </button>
        </>
      ) : kind === 'energy' ? (
        <>
          <button
            className="button secondary small"
            disabled={busy}
            onClick={() => void run('energy', 1)}
          >
            导出今日 CSV
          </button>
          <button
            className="button secondary small"
            disabled={busy}
            onClick={() => void run('energy', 30)}
          >
            导出本月 CSV
          </button>
        </>
      ) : (
        <button
          className="button secondary small"
          disabled={busy}
          onClick={() => void run('environment')}
        >
          <Download size={15} />
          导出近 30 天 CSV
        </button>
      )}
      <span role="status">{busy ? '正在处理…' : message}</span>
    </div>
  );
}
