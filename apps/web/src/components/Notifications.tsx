'use client';
import { Bell } from 'lucide-react';
import { useEffect, useState, useRef } from 'react';
import useSWR from 'swr';
import { api, getCookie, API_URL } from '../lib/api';
import { signedOut } from '../lib/mt5';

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

  type Item = {
    _id: string;
    title: string;
    category: string;
    detail: string;
    href: string;
    created: number;
    expires: number;
    read: boolean;
  };
  const url = '/api/v1/mt5/inbox';
  const feed = useSWR(
    ended ? null : [url, owner],
    () => api.get<{ items: Item[]; partial: boolean; incomplete: boolean }>(url),
    { refreshInterval: 30000, errorRetryInterval: 30000 },
  );
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    dialog.current?.close();
  }, [path]);
  useEffect(() => {
    const stop = () => end(true);
    window.addEventListener(signedOut, stop);
    const tick = () => setNow(Date.now());
    tick();
    const timer = setInterval(tick, 5000);
    return () => {
      clearInterval(timer);
      window.removeEventListener(signedOut, stop);
    };
  }, []);
  if (ended) return null;
  const items = (feed.data?.items ?? []).map((i) => ({
    ...i,
    id: i._id,
    group: i.category + ' · ' + stamp(i.created / 1000) + (i.expires <= now ? ' · History' : ''),
    unread: !i.read && i.expires > now,
  }));
  const count = items.filter((i) => i.unread).length;
  function seen(ids: string[]) {
    if (!ids.length) return;
    setFailed(false);
    void fetch(API_URL + url + '/read', {
      method: 'POST',
      credentials: 'include',
      keepalive: true,
      headers: { 'content-type': 'application/json', 'x-csrf-token': getCookie('atc_csrf') ?? '' },
      body: JSON.stringify({ ids }),
    })
      .then((r) => {
        if (!r.ok) throw Error();
        return feed.mutate();
      })
      .catch(() => setFailed(true));
  }
  const missing = feed.error || feed.data?.partial || feed.data?.incomplete;
  const loading = feed.isLoading;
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
        {feed.data?.partial && <p>Some account or journal checks are unavailable.</p>}
        {failed && <p>Unable to mark read. Retry.</p>}
        {!items.length && !loading && !missing && (
          <p>No recent setup alerts or current warnings.</p>
        )}
        {items.map((i) => (
          <a
            key={i.id}
            href={i.href}
            data-unread={i.unread}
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
