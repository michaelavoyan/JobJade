import { useCallback, useEffect, useRef, useState } from "react";

export interface QueuedSaveOptions<T> {
  /** Latest server value; ignored while a local edit or save is in flight. */
  serverValue: T | undefined;
  /** Value shown until the server value exists. */
  initialValue: T;
  /** Writes one value and resolves to the server's canonical value. */
  save: (next: T) => Promise<T>;
  /** Notified after each successful write. */
  onSaved?: (saved: T) => void;
}

/**
 * Keep a fast local control live while writes serialize and coalesce to the
 * newest value. A failed write rolls back to the last saved value and drops
 * newer pending edits. Queued writes keep running if the component unmounts.
 */
export function useQueuedSave<T>({
  serverValue,
  initialValue,
  save,
  onSaved,
}: QueuedSaveOptions<T>) {
  const [value, setValue] = useState<T>(serverValue ?? initialValue);
  const savedValue = useRef<T>(serverValue ?? initialValue);
  const pendingValue = useRef<T | null>(null);
  const saving = useRef(false);
  const mounted = useRef(true);
  const saveRef = useRef(save);
  saveRef.current = save;
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (serverValue === undefined) return;
    if (saving.current || pendingValue.current !== null) return;
    savedValue.current = serverValue;
    setValue(serverValue);
  }, [serverValue]);

  const flush = useCallback(async () => {
    if (saving.current) return;
    saving.current = true;
    try {
      while (pendingValue.current !== null) {
        const next = pendingValue.current;
        pendingValue.current = null;
        try {
          const saved = await saveRef.current(next);
          savedValue.current = saved;
          onSavedRef.current?.(saved);
          if (pendingValue.current === null && mounted.current) setValue(saved);
        } catch {
          pendingValue.current = null;
          if (mounted.current) setValue(savedValue.current);
          break;
        }
      }
    } finally {
      saving.current = false;
    }
  }, []);

  const enqueue = useCallback(
    (next: T) => {
      setValue(next);
      pendingValue.current = next;
      void flush();
    },
    [flush],
  );

  return { value, save: enqueue };
}
