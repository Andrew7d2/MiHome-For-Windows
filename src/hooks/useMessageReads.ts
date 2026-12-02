import { useEffect, useMemo, useState } from 'react';
import type { HomeMessage, Snapshot } from '../../shared/types';
import { orderScope } from '../../shared/device-ui';
import { applyMessageReads, messageReadKey, parseMessageReads } from '../../shared/message-reads';

export function useMessageReads(snapshot: Snapshot | null, messages: HomeMessage[]) {
  const scoped =
    snapshot?.mode === 'live'
      ? messages.filter((message) => message.homeId === snapshot.homeId)
      : [];
  const scope = snapshot ? orderScope(snapshot) : '';
  const key = `mihome.message-reads:${scope}`;
  const [revision, setRevision] = useState(0);
  const ids = useMemo(() => {
    try {
      return parseMessageReads(localStorage.getItem(key));
    } catch {
      return [];
    }
  }, [key, revision]);
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.key === key || event.key === null) setRevision((value) => value + 1);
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
      localStorage.setItem(
        key,
        JSON.stringify([...new Set([...existing, ...current])].slice(-2000)),
      );
      setRevision((value) => value + 1);
    },
  };
}
