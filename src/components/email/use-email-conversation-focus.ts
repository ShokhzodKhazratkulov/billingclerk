"use client";

import { useCallback, useEffect, useRef } from "react";

/**
 * Owns focus when the responsive Email workspace swaps its list and reader.
 * The activating thread remains the restoration target after Back, while the
 * newly visible conversation region receives focus as soon as it mounts.
 */
export function useEmailConversationFocus(selectedThreadId: string | null) {
  const conversationRegionRef = useRef<HTMLElement>(null);
  const originatingThreadRef = useRef<HTMLButtonElement | null>(null);
  const restoreThreadFocusRef = useRef(false);

  useEffect(() => {
    if (selectedThreadId && originatingThreadRef.current) {
      conversationRegionRef.current?.focus();
      return;
    }
    if (!selectedThreadId && restoreThreadFocusRef.current) {
      restoreThreadFocusRef.current = false;
      originatingThreadRef.current?.focus();
    }
  }, [selectedThreadId]);

  const rememberThreadTrigger = useCallback((trigger: HTMLButtonElement) => {
    originatingThreadRef.current = trigger;
  }, []);

  const requestThreadFocusRestore = useCallback(() => {
    restoreThreadFocusRef.current = true;
  }, []);

  return {
    conversationRegionRef,
    rememberThreadTrigger,
    requestThreadFocusRestore,
  };
}
