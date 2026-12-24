import { useEffect, useLayoutEffect, useEffectEvent, useRef, useState } from 'react';
import { mergeSettingsDraft, settingsEqual } from '../../shared/settings-draft';
import type { Settings } from '../../shared/types';

export function useSettingsDraft(
  incoming: Settings,
  draftRevision?: number,
  onDirtyChange?: (dirty: boolean) => void,
) {
  const [draft, setDraft] = useState(incoming);
  const [base, setBase] = useState(incoming);
  const draftRef = useRef(draft);
  const baseRef = useRef(base);
  useLayoutEffect(() => {
    draftRef.current = draft;
    baseRef.current = base;
  }, [draft, base]);
  const [conflicts, setConflicts] = useState<string[]>([]);
  const [acknowledged, setAcknowledged] = useState(false);
  const [externalChange, setExternalChange] = useState(false);
  const dirty = !settingsEqual(draft, base);

  function clearConflict() {
    setConflicts([]);
    setAcknowledged(false);
    setExternalChange(false);
  }

  function reset() {
    setBase(incoming);
    setDraft(incoming);
    clearConflict();
  }
  const resetOnRevision = useEffectEvent(reset);

  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  useEffect(() => {
    const previous = baseRef.current;
    const current = draftRef.current;
    if (settingsEqual(previous, incoming)) return;
    const localDirty = !settingsEqual(current, previous);
    const merged = mergeSettingsDraft(previous, current, incoming);
    setBase(incoming);
    setDraft(merged.settings);
    if (settingsEqual(merged.settings, incoming)) clearConflict();
    else if (localDirty) {
      setExternalChange(true);
      setConflicts((before) => [...new Set([...before, ...merged.conflicts])]);
      if (merged.conflicts.length) setAcknowledged(false);
    }
  }, [incoming]);
  useEffect(() => resetOnRevision(), [draftRevision]);

  function update<K extends keyof Settings>(key: K, value: Settings[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  return {
    draft,
    base,
    dirty,
    conflicts,
    acknowledged,
    setAcknowledged,
    externalChange,
    reset,
    update,
  };
}
