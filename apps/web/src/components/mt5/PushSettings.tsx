'use client';
import { useState } from 'react';
import useSWR from 'swr';
import { api } from '../../lib/api';
type Settings = {
  enabled: boolean;
  key: string | null;
  devices: { _id: string; accepted?: number; failed?: number }[];
  options: { categories: string[]; from: string; to: string };
};
const path = '/api/v1/mt5/push';
const labels = {
  setup: 'M5 setups',
  news: 'USD events',
  risk: 'Risk limits',
  connection: 'Terminal offline',
  review: 'Trade reviews',
  session: 'Session openings',
  weekly: 'Weekly summary',
};
async function current() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return null;
  const registration = await navigator.serviceWorker.getRegistration();
  const sub = await registration?.pushManager.getSubscription();
  if (!sub) return null;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sub.endpoint));
  return Array.from(new Uint8Array(digest), (x) => x.toString(16).padStart(2, '0')).join('');
}
export function PushSettings({ owner }: { owner: string }) {
  const { data, error, mutate } = useSWR([path, owner], async () => ({
    ...(await api.get<Settings>(path)),
    id: await current().catch(() => null),
  }));
  const [message, say] = useState('');
  const [busy, setBusy] = useState(false);
  async function run(action: () => Promise<string>) {
    setBusy(true);
    say('');
    try {
      say(await action());
      await mutate();
    } catch {
      say('Could not complete the request. Check browser permissions and push configuration.');
    } finally {
      setBusy(false);
    }
  }
  if (error) return <p>Push settings unavailable. Check Observer configuration.</p>;
  if (!data) return <p>Checking push settings…</p>;
  const here = data.devices.find((d) => d._id === data.id);
  const ready = data.key && data.enabled;
  return (
    <section className="card desk-panel challenge">
      <h2>Push notifications</h2>
      {!ready && (
        <p className="hint">API setup required · Configure VAPID keys and enable the scheduler.</p>
      )}
      <div className="desk-line">
        {!here ? (
          <button
            disabled={busy || !ready}
            className="btn btn-primary"
            onClick={() =>
              run(async () => {
                if (!data.key || !('PushManager' in window) || !('Notification' in window))
                  return 'Use a browser with Web Push over HTTPS.';
                if ((await Notification.requestPermission()) !== 'granted')
                  return 'Allow notifications in browser settings.';
                const reg = await navigator.serviceWorker.getRegistration();
                if (!reg?.active)
                  return 'Install the production web app or reload after the service worker starts.';
                const sub =
                  (await reg.pushManager.getSubscription()) ??
                  (await reg.pushManager.subscribe({
                    userVisibleOnly: true,
                    applicationServerKey: data.key,
                  }));
                await api.post(path, sub.toJSON());
                return 'Registered on this browser.';
              })
            }
          >
            Enable on this browser
          </button>
        ) : (
          <button
            className="btn"
            disabled={busy || !ready}
            onClick={() =>
              run(async () => {
                await api.post(path + '/test', { _id: here._id });
                return 'Accepted by push service. Check your notifications.';
              })
            }
          >
            Send test notification
          </button>
        )}
      </div>
      {data.devices.map((d) => (
        <div className="review-row" key={d._id}>
          <div>
            <strong>{here === d ? 'This browser' : 'Browser · ' + d._id.slice(-6)}</strong>
            <br />
            <span>
              {(d.failed ?? 0) > (d.accepted ?? 0)
                ? 'Last delivery failed'
                : d.accepted
                  ? 'Last accepted ' + new Date(d.accepted).toLocaleString()
                  : 'Registered'}
            </span>
          </div>
          <button
            disabled={busy}
            className="btn"
            onClick={() =>
              run(async () => {
                await api.post(path + '/remove', { _id: d._id });
                if (here === d)
                  await (
                    await (
                      await navigator.serviceWorker.getRegistration()
                    )?.pushManager.getSubscription()
                  )?.unsubscribe();
                return 'Browser removed.';
              })
            }
          >
            Remove
          </button>
        </div>
      ))}
      <p className="hint">
        Preferences apply across your browsers. Equal times disable quiet hours. The inbox remains
        active.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          void run(async () => {
            await api.post(path + '/options', {
              categories: f.getAll('category'),
              from: f.get('from'),
              to: f.get('to'),
            });
            return 'Preferences saved.';
          });
        }}
      >
        {Object.entries(labels).map(([id, label]) => (
          <label key={id}>
            <input
              type="checkbox"
              name="category"
              value={id}
              defaultChecked={data.options.categories.includes(id)}
            />{' '}
            {label}
          </label>
        ))}
        <label>
          Quiet from · CAT
          <input
            className="input"
            required
            type="time"
            name="from"
            defaultValue={data.options.from}
          />
        </label>
        <label>
          Until · CAT
          <input className="input" required type="time" name="to" defaultValue={data.options.to} />
        </label>
        <div>
          <button className="btn" disabled={busy}>
            Save preferences
          </button>
        </div>
      </form>
      <span role="status">{message}</span>
    </section>
  );
}
