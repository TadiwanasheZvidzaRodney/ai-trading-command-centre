'use client';
import { useState } from 'react';
import { Automatic } from './Automatic';
import useSWR from 'swr';
import { api, ApiError } from '../../lib/api';
import { useAuthStatus } from '../../lib/hooks';

type Trade = {
  ticket: string;
  strategy: string;
  netR: number;
  setup: boolean;
  risk: boolean;
  news: boolean;
  note: string;
};
type Book = { revision: number; trades: Trade[] };
const url = '/api/v1/mt5/challenge';
export function summary(rows: Trade[]) {
  const n = rows.length;
  const rate = (test: (row: Trade) => boolean) =>
    n ? Math.round((100 * rows.filter(test).length) / n) + '%' : '—';
  const total = rows.reduce((sum, t) => sum + t.netR, 0);
  return {
    'Setup followed': rate((t) => t.setup),
    'All rules': rate((t) => t.setup && t.risk && t.news),
    'Win rate': rate((t) => t.netR > 0),
    'Net R': total.toFixed(2),
    'Avg R': n ? (total / n).toFixed(2) : '—',
  };
}
export function Challenge() {
  const auth = useAuthStatus();
  const user = auth.data?.mode === 'session' && auth.data.authenticated && auth.data.user;
  if (auth.isLoading) return <p>Checking session…</p>;
  return user && !auth.error ? (
    <Automatic owner={user.id} key={user.id}>
      <Review owner={user.id} />
    </Automatic>
  ) : (
    <p>Sign in to record demo trades.</p>
  );
}
function Review({ owner }: { owner: string }) {
  const { data, error, mutate } = useSWR([url, owner], () => api.get<Book>(url), {
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
    shouldRetryOnError: false,
  });
  const [edit, set] = useState<Trade | null>(null);
  const [saving, busy] = useState(false);
  const [message, say] = useState('');
  if (error)
    return (
      <p role="alert">
        Challenge unavailable. Check the MT5 Observer connection and session.{' '}
        <button className="btn" onClick={() => void mutate()}>
          Retry
        </button>
      </p>
    );
  if (!data) return <p>Loading challenge…</p>;
  const { trades, revision } = data;
  async function save(rows: Trade[]) {
    if (new Set(rows.map((t) => t.ticket)).size !== rows.length) {
      say('That position is already recorded.');
      return;
    }
    busy(true);
    say('');
    try {
      const next = await api.post<Book>(url, { revision, trades: rows });
      await mutate(next, false);
      set(null);
      say('Saved');
    } catch (e) {
      say(
        e instanceof ApiError && e.status === 409
          ? 'Updated elsewhere. Reload before editing.'
          : 'Save failed. Check your entries and connection.',
      );
    } finally {
      busy(false);
    }
  }
  return (
    <section className="card desk-panel challenge">
      <div className="desk-line">
        <h2>30-trade challenge</h2>
        <strong>{trades.length} / 30</strong>
      </div>
      <progress aria-label="Demo trades completed" max={30} value={trades.length} />
      <div className="review-stats">
        {Object.entries(summary(trades)).map(([label, value]) => (
          <div key={label}>
            {label}
            <strong>{value}</strong>
          </div>
        ))}
      </div>
      <p className="hint">
        Log each closed demo position once. Net R is profit or loss after costs divided by initial
        risk. All rules requires all three checks.
      </p>
      {edit ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            const row = {
              ticket: String(f.get('ticket')).trim(),
              strategy: String(f.get('strategy')).trim(),
              netR: Number(f.get('netR')),
              setup: f.has('setup'),
              risk: f.has('risk'),
              news: f.has('news'),
              note: String(f.get('note')),
            };
            void save(
              edit.ticket
                ? trades.map((t) => (t.ticket === edit.ticket ? row : t))
                : [...trades, row],
            );
          }}
        >
          <label>
            Position ID
            <input
              className="input"
              name="ticket"
              inputMode="numeric"
              pattern="[1-9][0-9]{0,19}"
              required
              defaultValue={edit.ticket}
            />
          </label>
          <label>
            Strategy
            <input
              className="input"
              name="strategy"
              required
              maxLength={80}
              defaultValue={edit.strategy}
            />
          </label>
          <label>
            Net R
            <input
              className="input"
              name="netR"
              type="number"
              required
              min="-10000"
              max="10000"
              step="any"
              defaultValue={edit.ticket ? edit.netR : ''}
            />
          </label>
          <label>
            Review note
            <input className="input" name="note" maxLength={500} defaultValue={edit.note} />
          </label>
          {(['setup', 'risk', 'news'] as const).map((k, i) => (
            <label key={k}>
              <input type="checkbox" name={k} defaultChecked={edit[k]} />{' '}
              {['Followed setup', 'Respected risk limit', 'Avoided news blackout'][i]}
            </label>
          ))}
          <div>
            <button className="btn btn-primary" disabled={saving}>
              Save trade
            </button>{' '}
            <button type="button" className="btn" disabled={saving} onClick={() => set(null)}>
              Cancel
            </button>
          </div>
        </form>
      ) : trades.length === 30 ? (
        <strong>Challenge complete</strong>
      ) : (
        <button
          className="btn btn-primary"
          disabled={saving}
          onClick={() => {
            say('');
            set({
              ticket: '',
              strategy: '',
              note: '',
              netR: 0,
              setup: false,
              news: false,
              risk: false,
            });
          }}
        >
          Log demo trade
        </button>
      )}
      <span role="status">{message}</span>
      {trades
        .slice()
        .reverse()
        .map((t) => (
          <div key={t.ticket} className="review-row">
            <div>
              <strong>
                {t.strategy} · {t.netR}R
              </strong>
              <br />
              <span>
                #{t.ticket} · {[t.setup, t.risk, t.news].filter(Boolean).length}/3 rules
              </span>
              {t.note && <p>{t.note}</p>}
            </div>
            <div>
              <button
                className="btn"
                disabled={!!edit || saving}
                onClick={() => {
                  say('');
                  set(t);
                }}
              >
                Edit
              </button>{' '}
              <button
                className="btn"
                disabled={!!edit || saving}
                onClick={() => {
                  if (confirm('Remove position #' + t.ticket + ' from this challenge?'))
                    void save(trades.filter((x) => x.ticket !== t.ticket));
                }}
              >
                Remove
              </button>
            </div>
          </div>
        ))}
    </section>
  );
}
