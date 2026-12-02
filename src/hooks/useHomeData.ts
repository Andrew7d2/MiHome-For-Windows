import { errorMessage } from '../../shared/errors';
import { useEffect, useState } from 'react';
import type { HistoryPoint, QrLogin, Snapshot } from '../../shared/types';
import { bridge } from '../bridge';
import type { Page } from '../lib/navigation';

export function useSession() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [busy, setBusy] = useState('bootstrap');
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [now, setNow] = useState(Date.now());
  const [loginOpen, setLoginOpen] = useState(false);
  const [qr, setQr] = useState<QrLogin | null>(null);
  const [loginStatus, setLoginStatus] = useState('');

  useEffect(() => {
    let mounted = true;
    bridge
      .bootstrap()
      .then((value) => mounted && setSnapshot(value))
      .catch((cause) => mounted && setError(errorMessage(cause)))
      .finally(() => mounted && setBusy(''));
    const unsubscribe = bridge.onSnapshot((value) => mounted && setSnapshot(value));
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(''), 4500);
    return () => clearTimeout(timer);
  }, [toast]);

  function finishLogin(value: Snapshot): void {
    setSnapshot(value);
    setLoginOpen(false);
    setQr(null);
    setLoginStatus('');
    setError('');
    setToast('已连接米家账号');
  }

  useEffect(() => {
    if (loginOpen && qr && snapshot?.mode === 'live') finishLogin(snapshot);
  }, [loginOpen, qr, snapshot?.mode]);

  useEffect(() => {
    if (!loginOpen || !qr) return;
    let alive = true;
    let inFlight = false;
    const timer = setInterval(async () => {
      if (inFlight) return;
      if (Date.now() >= qr.expiresAt) {
        setLoginStatus('二维码已过期，请刷新');
        clearInterval(timer);
        return;
      }
      try {
        inFlight = true;
        const result = await bridge.loginPoll(qr.id);
        if (!alive) return;
        if (result.status === 'success' && result.snapshot) {
          finishLogin(result.snapshot);
        } else if (result.status === 'expired') {
          setLoginStatus('二维码已过期，请刷新');
          clearInterval(timer);
        }
      } catch (cause) {
        if (alive) {
          setLoginStatus(errorMessage(cause));
          clearInterval(timer);
        }
      } finally {
        inFlight = false;
      }
    }, 1800);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [loginOpen, qr]);

  async function perform(
    label: string,
    work: () => Promise<void>,
    onError?: (message: string) => void,
  ): Promise<void> {
    setBusy(label);
    setError('');
    try {
      await work();
    } catch (cause) {
      const message = errorMessage(cause);
      setError(message);
      onError?.(message);
    } finally {
      setBusy('');
    }
  }

  async function startLogin(): Promise<void> {
    if (busy) return;
    setLoginOpen(true);
    setQr(null);
    setLoginStatus('正在获取二维码…');
    await perform(
      'login',
      async () => {
        if (snapshot?.mode === 'demo') setSnapshot(await bridge.setDemo(false));
        const result = await bridge.loginStart();
        if ('status' in result) finishLogin(result.snapshot);
        else {
          setQr(result);
          setLoginStatus('使用米家 App 扫码，在手机上确认登录');
        }
      },
      () => setLoginStatus('二维码获取失败，请重试'),
    );
  }

  return {
    snapshot,
    setSnapshot,
    busy,
    error,
    setError,
    toast,
    setToast,
    now,
    perform,
    loginOpen,
    setLoginOpen,
    qr,
    setQr,
    loginStatus,
    startLogin,
  };
}

export function useHistory(
  snapshot: Snapshot | null,
  page: Page,
  setError: (message: string) => void,
) {
  const [history, setHistory] = useState<HistoryPoint[]>([]);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyDays, setHistoryDays] = useState(7);

  useEffect(() => {
    setHistory([]);
    setHistoryBusy(false);
  }, [snapshot?.mode, snapshot?.account?.id, snapshot?.homeId]);
  useEffect(() => {
    if (!snapshot || snapshot.mode === 'disconnected' || !['environment', 'energy'].includes(page))
      return;
    let valid = true;
    setHistoryBusy(true);
    bridge
      .history(historyDays)
      .then((points) => valid && setHistory(points))
      .catch((cause) => valid && setError(errorMessage(cause)))
      .finally(() => valid && setHistoryBusy(false));
    return () => {
      valid = false;
    };
  }, [
    page,
    historyDays,
    snapshot?.mode,
    snapshot?.account?.id,
    snapshot?.homeId,
    snapshot?.lastSync,
  ]);

  return { history, historyBusy, historyDays, setHistoryDays };
}
