import { BrandIcon } from './BrandIcon';
import { QrCode, RefreshCw, ShieldCheck, X } from 'lucide-react';
import type { QrLogin } from '../../shared/types';
import type { Confirmation } from '../lib/navigation';

interface ConfirmationDialogProps {
  confirm: Confirmation | null;
  error: string;
  busy: string;
  onClose: () => void;
  onConfirm: () => void;
}
export function ConfirmationDialog({
  confirm,
  error,
  busy,
  onClose,
  onConfirm,
}: ConfirmationDialogProps) {
  if (!confirm) return null;
  return (
    <div className="modal-backdrop">
      <div
        className="modal confirmation-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
      >
        <span className="modal-symbol">
          <ShieldCheck size={27} />
        </span>
        <h2 id="confirm-title">{confirm.title}</h2>
        <p>{confirm.body}</p>
        {error && (
          <div className="confirmation-error" role="alert">
            <p className="inline-error">{error}</p>
            <p>本次操作未能确认完成。请关闭此提示，刷新核对结果后再重新操作。</p>
          </div>
        )}
        <div className="modal-actions">
          <button className="button secondary" disabled={!!busy} onClick={onClose}>
            {error ? '关闭' : '取消'}
          </button>
          {!error && (
            <button className="button primary" disabled={!!busy} onClick={onConfirm}>
              {busy === 'confirm' ? '正在执行…' : '确认执行'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

interface LoginDialogProps {
  loginOpen: boolean;
  qr: QrLogin | null;
  busy: string;
  loginStatus: string;
  error: string;
  startLogin: () => Promise<void>;
  onClose: () => void;
}
export function LoginDialog({
  loginOpen,
  qr,
  busy,
  loginStatus,
  error,
  startLogin,
  onClose,
}: LoginDialogProps) {
  if (!loginOpen) return null;
  return (
    <div className="modal-backdrop">
      <div
        className="modal login-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="login-title"
      >
        <button className="modal-close icon-button" aria-label="关闭登录" onClick={onClose}>
          <X size={19} />
        </button>
        <span className="brand-symbol">
          <BrandIcon size={27} />
        </span>
        <span className="eyebrow">CONNECT YOUR HOME</span>
        <h2 id="login-title">扫码，回到你的家</h2>
        <p>使用米家 App 扫一扫</p>
        <div className="qr-container">
          {qr ? (
            <img alt="米家登录二维码" src={qr.image} />
          ) : (
            <div className="qr-loading">
              <QrCode size={50} />
              {busy === 'login' && <span className="loader" />}
            </div>
          )}
        </div>
        <p className="login-status">{loginStatus}</p>
        {error && <p className="inline-error">{error}</p>}
        <button
          className="text-button"
          disabled={busy === 'login'}
          onClick={() => void startLogin()}
        >
          <RefreshCw size={14} />
          刷新二维码
        </button>
        <div className="login-hint">
          <ShieldCheck size={15} />
          <span>账号凭据保存在本机，登录后自动同步家庭和设备。</span>
        </div>
        <small>当前服务器：中国大陆</small>
      </div>
    </div>
  );
}
