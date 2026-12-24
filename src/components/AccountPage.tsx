import { useEffect, useRef, useState } from 'react';
import { bridge } from '../bridge';
import { ArrowLeft, LogOut, QrCode, Users, Trash2 } from 'lucide-react';
import type { SavedAccount, Snapshot } from '../../shared/types';
import { BrandIcon } from './BrandIcon';
import { SectionHeading } from './ui';
import { operationScope } from '../../shared/operation-scope';
export function AccountPage({
  snapshot: s,
  busy,
  login,
  logout,
  onBack,
}: {
  snapshot: Snapshot;
  busy: boolean;
  login: () => void;
  logout: () => void;
  onBack: () => void;
}) {
  const [accounts, setAccounts] = useState<SavedAccount[]>([]);
  const [pending, setPending] = useState(false);
  const [accountError, setAccountError] = useState('');
  const [removeRequest, setRemoveRequest] = useState<{ id: string; scope: string } | null>(null);
  const scope = operationScope(s);
  const removing = removeRequest?.scope === scope ? removeRequest.id : null;
  const setRemoving = (id: string | null) => setRemoveRequest(id ? { id, scope } : null);
  const listRequest = useRef(0);
  const mounted = useRef(true);
  const load = async () => {
    const request = ++listRequest.current;
    try {
      const rows = (await bridge.accounts?.()) ?? [];
      if (mounted.current && request === listRequest.current) {
        setAccounts(rows);
        setAccountError('');
      }
    } catch {
      if (mounted.current && request === listRequest.current)
        setAccountError('已保存的账号暂不可读取');
    }
  };
  useEffect(() => {
    const requests = listRequest;
    mounted.current = true;
    void load();
    return () => {
      mounted.current = false;
      requests.current++;
    };
  }, [s.account?.id, s.mode]);
  const change = async (id: string, remove = false) => {
    if (pending || busy) return;
    setPending(true);
    setAccountError('');
    try {
      if (remove) {
        if (removing !== id) return;
        await bridge.forgetAccount(id, scope);
      } else await bridge.switchAccount(id);
      if (mounted.current) {
        setRemoving(null);
        await load();
      }
    } catch (error) {
      if (mounted.current) setAccountError((error as Error).message);
    } finally {
      if (mounted.current) setPending(false);
    }
  };
  return (
    <div className="settings-page account-page">
      <button className="text-button" onClick={onBack}>
        <ArrowLeft size={16} />
        返回
      </button>
      <section className="panel">
        <SectionHeading title="账号与连接" subtitle="选择服务器，连接你的米家家庭" />
        <div className="account-settings">
          <span className="avatar large">
            {s.account?.name.slice(0, 1) || <BrandIcon size={25} />}
          </span>
          <div>
            <h3>{s.account ? s.account.name || '未设置昵称' : '尚未登录'}</h3>
            <p>
              {s.mode === 'demo'
                ? '当前为演示模式，使用模拟数据'
                : s.account
                  ? `账号 ${s.account.id}`
                  : '扫码登录后，自动同步家庭和设备'}
            </p>
          </div>
          <span className={`connection-pill ${s.mode}`}>
            <span className="status-dot" />
            {s.mode === 'demo' ? '演示模式' : s.mode === 'live' ? '已连接' : '未连接'}
          </span>
        </div>
        <div className="settings-account-actions">
          <button className="button primary" disabled={busy || pending} onClick={login}>
            <QrCode size={16} />
            {s.account ? '添加或重新连接账号' : '连接米家账号'}
          </button>
          {s.mode !== 'disconnected' && (
            <button className="button quiet" disabled={busy || pending} onClick={logout}>
              <LogOut size={16} />
              断开连接
            </button>
          )}
        </div>
      </section>
      <section className="panel saved-accounts">
        <SectionHeading
          title="已保存的账号"
          subtitle="会话加密保存在本机，切换时不需要重复扫码；登录失效后仍需重新连接。"
        />
        {accountError && (
          <p role="alert" className="inline-error">
            {accountError}
          </p>
        )}
        {accounts.length ? (
          accounts.map((account) => (
            <div className="saved-account" key={account.id}>
              <Users size={20} />
              <div>
                <b>{account.name || '小米账号'}</b>
                <small>
                  ID {account.id}
                  {account.id === s.account?.id && s.mode === 'live' ? ' · 当前使用' : ''}
                </small>
              </div>
              {removing === account.id ? (
                <div className="account-remove-confirm">
                  <span>移除本机保存的登录？</span>
                  <button
                    className="text-button"
                    disabled={pending || busy}
                    onClick={() => void change(account.id, true)}
                  >
                    确认移除
                  </button>
                  <button className="text-button" onClick={() => setRemoving(null)}>
                    取消
                  </button>
                </div>
              ) : (
                <>
                  <button
                    className="button secondary small"
                    disabled={
                      pending || busy || (account.id === s.account?.id && s.mode === 'live')
                    }
                    onClick={() => void change(account.id)}
                  >
                    切换
                  </button>
                  <button
                    className="icon-button"
                    aria-label={`移除账号 ${account.id}`}
                    disabled={pending || busy}
                    onClick={() => setRemoving(account.id)}
                  >
                    <Trash2 size={16} />
                  </button>
                </>
              )}
            </div>
          ))
        ) : (
          <p className="data-footnote">暂无保存的账号。扫码连接后会保存在这里。</p>
        )}
        <p className="data-footnote">
          断开连接仍保留已保存的账号；点击移除可删除本机保存的会话。配置备份不包含这些会话。
        </p>
      </section>
      <p className="data-footnote">当前服务器：中国大陆。账号信息由小米服务返回。</p>
    </div>
  );
}
