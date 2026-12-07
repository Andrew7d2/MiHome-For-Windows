import { useEffect, useMemo, useState } from 'react';
import type { HomeMessage, Snapshot } from '../../shared/types';
import { orderScope } from '../../shared/device-ui';
import { applyMessageReads, messageReadKey, parseMessageReads } from '../../shared/message-reads';

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function useMessageReads(snapshot: Snapshot | null, messages: HomeMessage[]) {
  const scoped =
    snapshot?.mode === 'live'
      ? messages.filter((message) => message.homeId === snapshot.homeId)
      : [];
  const scope = snapshot ? orderScope(snapshot) : '';
  const key = `mihome.message-reads:${scope}`;
  const [saved, setSaved] = useState<{ key: string; value: string | null }>();
  const ids = useMemo(
    () => parseMessageReads(saved?.key === key ? saved.value : readStorage(key)),
    [key, saved],
  );
  useEffect(() => {
    setSaved({ key, value: readStorage(key) });
    const changed = (event: StorageEvent) => {
      if (event.key === key || event.key === null) setSaved({ key, value: readStorage(key) });
    };
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, [key]);
  return {
    ...applyMessageReads(snapshot?.notices ?? [], scoped, ids),
    markAllRead() {
      if (!snapshot) return;
      const existing = parseMessageReads(localStorage.getItem(key));
      const current = [
        ...snapshot.notices.map((message) => messageReadKey(message, false)),
        ...scoped.map((message) => messageReadKey(message, true)),
      ];
      const value = JSON.stringify([...new Set([...existing, ...current])].slice(-2000));
      localStorage.setItem(key, value);
      setSaved({ key, value });
    },
  };
}
