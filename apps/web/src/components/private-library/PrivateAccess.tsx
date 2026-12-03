'use client';

import Link from 'next/link';
import { Fragment, useCallback, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ApiError } from '../../lib/api';
import { useAuthStatus, useSystemInfo } from '../../lib/hooks';
import { createPrivateApi, privateOrigin, type PrivateApi } from './private-api';

const subscribe = () => () => {};
const browserOrigin = () => window.location.origin;
const serverOrigin = () => '';
const normalApi = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

export function PrivateAccess({
  children,
}: {
  children: (api: PrivateApi, onUnauthorized: () => void) => ReactNode;
}) {
  const origin = useSyncExternalStore(subscribe, browserOrigin, serverOrigin);
  if (!origin) return <p role="status">Checking private library access…</p>;
  if (new URL(origin).hostname !== 'localhost') {
    return <p className="banner warning">The private library is available only on localhost.</p>;
  }
  return <LocalAccess origin={origin}>{children}</LocalAccess>;
}

function LocalAccess({
  children, origin,
}: {
  children: (api: PrivateApi, onUnauthorized: () => void) => ReactNode;
  origin: string;
}) {
  const auth = useAuthStatus();
  const system = useSystemInfo();
  const [sessionRejected, setSessionRejected] = useState(false);
  const [checking, setChecking] = useState(false);
  const rejectSession = useCallback(() => setSessionRejected(true), []);
  const listener = privateOrigin('localhost', system.data?.privateKnowledge, [
    origin, new URL(normalApi || '/', origin).origin,
  ]);
  const api = useMemo(() => listener ? createPrivateApi(listener) : null, [listener]);

  async function recheck() {
    setChecking(true);
    try {
      await Promise.all([auth.mutate(), system.mutate()]);
      setSessionRejected(false);
    } catch {
      // The hooks surface errors; never display raw responses.
    } finally {
      setChecking(false);
    }
  }

  const retry = <button type="button" className="btn btn-ghost" onClick={recheck}>Check access again</button>;
  const accessError = <p className="banner error" role="alert">Could not verify private library access.</p>;
  if (checking || (!auth.error && auth.isLoading)) {
    return <p role="status">Checking private library access…</p>;
  }
  if (!auth.error && (sessionRejected || (auth.data?.mode === 'session' && !auth.data.authenticated))) {
    const expectedUnauthorized = system.error instanceof ApiError && system.error.status === 401;
    return <div className="stack">
      <p className="banner warning">Sign in to a local session to use the private library.</p>
      {system.error && !expectedUnauthorized ? accessError : null}
      <div><Link className="btn btn-primary" href="/login">Sign in</Link></div>
      {system.error && !expectedUnauthorized ? retry : null}
    </div>;
  }
  if (auth.error || system.error) {
    return <div className="stack">{accessError}{retry}</div>;
  }
  if (system.isLoading) {
    return <p role="status">Checking private library access…</p>;
  }
  if (!api) {
    return <div className="stack"><p className="banner warning">The private localhost listener is not configured for this workspace.</p>{retry}</div>;
  }
  if (auth.data?.mode !== 'session' || !auth.data.authenticated || !auth.data.user) {
    return <div className="stack"><p className="banner warning">The private library requires local session authentication.</p>{retry}</div>;
  }

  return <Fragment key={JSON.stringify([listener, auth.data.user.id])}>
    {children(api, rejectSession)}
  </Fragment>;
}
