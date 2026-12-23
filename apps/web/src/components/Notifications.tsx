'use client';
import { Bell } from 'lucide-react';
import { useEffect, useState, useRef } from 'react';
import useSWR from 'swr';
import { api } from '../lib/api';
import { signedOut } from '../lib/mt5';
import { useKillSwitch, usePaperAccount, useRiskLimits } from '../lib/hooks';

type Feed = {
  minutes: number;
  incomplete: boolean;
  events: { id: string; title: string; time: number }[];
  alerts: { id: string; name: string; deviceId: string; kind: string; time: number; rim: number }[];
};
type Notice = { id: string; group: string; title: string; detail: string; href: string };
const stamp = (time: number) =>
  new Date(time * 1000).toLocaleString('en-GB', {
    timeZone: 'Africa/Harare',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }) + ' CAT';
export function news(feed: Feed, now: number): Notice[] {
  const window = feed.minutes * 60;
  return feed.events
    .filter((e) => e.time >= now - window && e.time <= now + Math.max(window, 3600))
    .map((e) => {
      const active = e.time <= now + window;
      return {
        id: ['news', e.id, e.time, active].join('-'),
        group: active ? 'USD blackout' : 'Upcoming USD',
        title: e.title,
        detail: stamp(e.time) + ' · ±' + feed.minutes + ' min',
        href: '/calendar',
      };
    });
}
export function Notifications({ owner, path }: { owner: string; path: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [now, setNow] = useState(0);
  const [ended, end] = useState(false);

  const key = 'atc.inbox.' + owner;
  const [read, mark] = useState<string[]>(() => {
    if (typeof window === 'undefined') return [];
    try {
      const ids: unknown = JSON.parse(sessionStorage.getItem(key) ?? '[]');
      return Array.isArray(ids) ? ids.filter((x) => typeof x === 'string') : [];
    } catch {
      return [];
    }
  });
  const feed = useSWR(
    ended ? null : ['notifications', owner],
    () => api.get<Feed>('/api/v1/mt5/notifications'),
    { refreshInterval: 30000, errorRetryInterval: 30000 },
  );
  const risk = useKillSwitch(),
    account = usePaperAccount(),
    limits = useRiskLimits();
  useEffect(() => {
    dialog.current?.close();
  }, [path]);
  useEffect(() => {
    const stop = () => end(true);
    window.addEventListener(signedOut, stop);
    const tick = () => setNow(Date.now() / 1000);
    tick();
    const timer = setInterval(tick, 10000);
    return () => {
      clearInterval(timer);
      window.removeEventListener(signedOut, stop);
    };
  }, []);
  if (ended) return null;
  const items: Notice[] = [];
  function warn(id: string, title: string, detail: string, href = '/paper') {
    items.push({ id, group: 'Risk', title, detail, href });
  }
  if (risk.data?.enabled)
    warn(
      'halt' + risk.data.updatedAt,
      'Kill switch active',
      risk.data.reason || 'Review risk settings',
      '/settings',
    );
  const a = account.data;
  if (a?.valuationStale)
    warn('stale', 'Paper valuation stale', 'Check prices before reviewing P&L.');
  if (a && a.equity <= 0) warn('equity', 'Paper equity depleted', 'Review account exposure.');
  if (
    a &&
    limits.data &&
    a.openPositions !== undefined &&
    a.openPositions >= limits.data.maxPositions
  )
    warn('positions', 'Position limit reached', a.openPositions + ' open paper positions');
  if (feed.data && !feed.error) {
    items.push(...news(feed.data, now));
    for (const s of feed.data.alerts)
      items.push({
        id: s.id,
        group: 'M5 · ' + s.kind,
        title: s.name + ' · Rim ' + s.rim,
        detail: stamp(s.time),
        href: '/analysis#mt5?' + new URLSearchParams({ device: s.deviceId, setup: s.id }),
      });
  }
  const count = items.filter((x) => !read.includes(x.id)).length;
  function seen(ids: string[]) {
    const next = [...new Set([...ids, ...read])].slice(0, 200);
    mark(next);
    try {
      sessionStorage.setItem(key, JSON.stringify(next));
    } catch {
      /* Read state remains in memory when storage is unavailable. */
    }
  }
  const missing =
    feed.error || account.error || risk.error || limits.error || feed.data?.incomplete;
  const loading = feed.isLoading || risk.isLoading || account.isLoading || limits.isLoading;
  return (
    <>
      <button
        className="inbox-trigger"
        aria-label={'Notifications, ' + count + ' unread' + (missing ? ', limited coverage' : '')}
        aria-haspopup="dialog"
        onClick={() => {
          dialog.current?.showModal();
          void feed.mutate();
        }}
      >
        <Bell size={19} />
        {(count > 0 || missing) && <b>{count || '!'}</b>}
      </button>
      <dialog className="inbox" ref={dialog} aria-labelledby="inbox-title">
        <div>
          <h2 id="inbox-title">Notifications</h2>
          <button className="btn" onClick={() => dialog.current?.close()}>
            Close
          </button>
        </div>
        <div>
          <span>{count} unread</span>
          <button className="btn" disabled={!count} onClick={() => seen(items.map((i) => i.id))}>
            Mark all read
          </button>
        </div>
        {loading && <p>Checking feeds…</p>}
        {feed.error ? (
          <p>MT5 alerts and event warnings unavailable.</p>
        ) : (
          feed.data?.incomplete && <p>Calendar coverage incomplete or stale. Verify news times.</p>
        )}
        {(risk.error || account.error || limits.error) && <p>Risk checks incomplete.</p>}
        {!items.length && !loading && !missing && (
          <p>No recent setup alerts or current warnings.</p>
        )}
        {items.map((i) => (
          <a
            key={i.id}
            href={i.href}
            data-unread={!read.includes(i.id)}
            onClick={() => {
              seen([i.id]);
              dialog.current?.close();
            }}
          >
            <small>{i.group}</small>
            <strong>{i.title}</strong>
            <span>{i.detail}</span>
          </a>
        ))}
      </dialog>
    </>
  );
}
