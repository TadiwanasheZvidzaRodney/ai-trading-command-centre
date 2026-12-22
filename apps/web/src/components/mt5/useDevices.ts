'use client';

import { useEffect, useState, useCallback, useRef } from 'react';
import { api, ApiError } from '../../lib/api';
import { devicesPath, signedOut, type Device } from '../../lib/mt5';

type Snapshot = { devices?: Device[]; sampled: number; error?: 'disabled' | 'session' | 'offline' };

// Scoped to the mounted owner. Never put pairing responses into a shared cache.
export function useDevices() {
  const [snapshot, setSnapshot] = useState<Snapshot>({ sampled: 0 });
  const [now, setNow] = useState(0);
  const trigger = useRef<() => void>(() => {});
  const refresh = useCallback(() => trigger.current(), []);
  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    let active: AbortController | undefined;
    const clear = () => {
      window.clearTimeout(timer);
      active?.abort();
    };
    const end = () => {
      stopped = true;
      clear();
      setSnapshot({ sampled: 0, error: 'session' });
    };
    async function load() {
      clear();
      if (stopped || document.hidden) return;
      const request = new AbortController();
      active = request;
      const timeout = window.setTimeout(() => request.abort('timeout'), 8000);
      const sampled = Date.now();
      let retry = true;
      try {
        const devices = await api.get<Device[]>(devicesPath, request.signal);
        if (request !== active || request.signal.aborted) return;
        if (!Array.isArray(devices)) throw new Error('Invalid device response');
        setSnapshot({ devices, sampled });
        setNow(Date.now());
      } catch (error) {
        if (request !== active || stopped || document.hidden) return;
        if (error instanceof ApiError && [401, 403].includes(error.status)) return end();
        if (error instanceof ApiError && error.status === 404) {
          retry = false;
          setSnapshot({ sampled: 0, error: 'disabled' });
        } else setSnapshot((prev) => ({ ...prev, error: 'offline' }));
      } finally {
        window.clearTimeout(timeout);
        if (!stopped && request === active && !document.hidden && retry)
          timer = window.setTimeout(load, 5000);
      }
    }
    trigger.current = load;
    const tick = window.setInterval(() => {
      if (!document.hidden) setNow(Date.now());
    }, 1000);
    const resume = () => {
      setNow(Date.now());
      void load();
    };
    const hide = () => {
      clear();
      setSnapshot({ sampled: 0 });
    };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('focus', resume);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', resume);
    window.addEventListener(signedOut, end);
    void load();
    return () => {
      stopped = true;
      clear();
      window.clearInterval(tick);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('focus', resume);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', resume);
      window.removeEventListener(signedOut, end);
    };
  }, []);
  return { ...snapshot, elapsed: Math.max(0, now - snapshot.sampled), refresh };
}
