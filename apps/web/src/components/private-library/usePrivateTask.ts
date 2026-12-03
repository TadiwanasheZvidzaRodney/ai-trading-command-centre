import { useEffect, useRef } from 'react';

// Each interaction owns at most one request (or sequential batch). Unmount clears it.
export function usePrivateTask() {
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  return function start() {
    if (active.current) return null;
    const controller = new AbortController();
    active.current = controller;
    return {
      signal: controller.signal,
      finish() {
        if (active.current === controller) active.current = null;
      },
    };
  };
}
