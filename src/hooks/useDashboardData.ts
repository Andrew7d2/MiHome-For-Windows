import { useEffect, useRef, useState } from 'react';
import type { DailyEnergyPoint, HomeMessage, Snapshot } from '../../shared/types';
import type { Page } from '../lib/navigation';
import { bridge } from '../bridge';
import { reconcileDailyEnergy } from '../../shared/energy';
import { errorMessage } from '../../shared/errors';
import { visiblePoll } from '../lib/visible-poll';

export function useDailyEnergy(snapshot: Snapshot | null, page: Page) {
  const [dailyEnergy, setDaily] = useState<DailyEnergyPoint[]>([]),
    [energyBusy, setBusy] = useState(false);
  const [energyError, setError] = useState('');
  const annualScope = useRef('');
  const { mode, account, homeId, lastSync } = snapshot ?? {};
  const accountId = account?.id;
  useEffect(() => {
    annualScope.current = '';
    setDaily([]);
    setError('');
    setBusy(false);
  }, [mode, accountId, homeId]);
  useEffect(() => {
    if (!mode || mode === 'disconnected' || page !== 'energy') return;
    let alive = true;
    setBusy(true);
    setError('');
    void (async () => {
      try {
        const scope = JSON.stringify([mode, accountId, homeId, new Date().getFullYear()]);
        const points = await bridge.energyHistory(annualScope.current === scope ? 62 : 400);
        if (alive) {
          annualScope.current = scope;
          setDaily((previous) => reconcileDailyEnergy(previous, points, Date.now()));
        }
      } catch (error) {
        if (alive) setError(errorMessage(error));
      } finally {
        if (alive) setBusy(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [page, mode, accountId, homeId, lastSync]);
  return { dailyEnergy, energyBusy, energyError };
}

export function useHomeMessages(snapshot: Snapshot | null) {
  const [messages, setMessages] = useState<HomeMessage[]>([]),
    [messageBusy, setBusy] = useState(false),
    [messageError, setError] = useState('');
  const reload = useRef<() => void>(() => {});
  const { mode, account, homeId } = snapshot ?? {};
  const accountId = account?.id;
  useEffect(() => {
    setMessages([]);
    setError('');
    setBusy(false);
    if (mode !== 'live' || !homeId) {
      reload.current = () => {};
      return;
    }
    const polling = visiblePoll({
      interval: 15_000,
      immediate: false,
      read: () => bridge.messages(),
      onStart: () => {
        setBusy(true);
        setError('');
      },
      onValue: (rows) => setMessages(rows.filter((message) => message.homeId === homeId)),
      onError: (error) => setError(errorMessage(error)),
      onSettled: () => setBusy(false),
    });
    reload.current = () => void polling.refresh();
    return () => {
      polling.stop();
      reload.current = () => {};
    };
  }, [mode, accountId, homeId]);
  useEffect(
    () => reload.current(),
    [snapshot?.mode, snapshot?.account?.id, snapshot?.homeId, snapshot?.lastSync],
  );
  return { messages, messageBusy, messageError, reloadMessages: () => reload.current() };
}
