'use client';

import { Sessions } from '@/components/Sessions';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  ArrowUpRight,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  Radio,
  RefreshCw,
  Target,
} from 'lucide-react';
import type { InstrumentSymbol, Timeframe } from '@atc/shared';
import { useMarketQuotes, useCandles, useCalendar, useTasks, useAuthStatus } from '@/lib/hooks';
import { PriceChart } from '@/components/PriceChart';
import { useDevices } from '@/components/mt5/useDevices';
import { connection } from '@/lib/mt5';

const assets = [
  ['XAU/USD', 'Gold', 'Au'],
  ['EUR/USD', 'Euro', '€'],
  ['GBP/USD', 'British pound', '£'],
] as const;
const cat = (date: string | number) =>
  new Date(date).toLocaleString('en-GB', {
    timeZone: 'Africa/Harare',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
function Monitor() {
  const { devices, error, elapsed, refresh } = useDevices();
  const enabled = devices?.filter((d) => d.state !== 'revoked');
  const terminal = enabled?.find((d) => connection(d, elapsed, false).fresh) ?? enabled?.[0];
  if (error)
    return (
      <button className="btn" onClick={refresh}>
        MT5 unavailable · Retry
      </button>
    );
  if (!terminal)
    return devices ? (
      <Link className="btn" href="/mt5">
        Pair a demo terminal <ArrowUpRight size={16} />
      </Link>
    ) : (
      <p>Checking terminals…</p>
    );
  const view = connection(terminal, elapsed, false);
  return (
    <>
      <div className="desk-line">
        <strong>{terminal.name}</strong>
        <span className={'badge ' + (view.fresh ? 'ok' : 'warn')}>{view.status}</span>
      </div>
      <p>
        {terminal.symbol} · {view.price} · {view.tick}
      </p>
      <dl className="desk-data">
        {[
          ['Bid', terminal.quote?.tick.bid],
          ['Ask', terminal.quote?.tick.ask],
          ['Spread (pts)', terminal.quote?.spreadPoints],
        ].map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v ?? '—'}</dd>
          </div>
        ))}
      </dl>
      <Link className="desk-textlink" href="/analysis#mt5">
        Open MT5 analysis <ArrowUpRight size={15} />
      </Link>
    </>
  );
}
function Agenda() {
  const { data, error, isLoading } = useCalendar({ impact: 'high', limit: 500 });
  const [now, setNow] = useState(0);
  useEffect(() => {
    const update = () => setNow(Date.now());
    update();
    const id = setInterval(update, 30000);
    return () => clearInterval(id);
  }, []);
  const rows = data?.events
    .filter((e) => e.currency === 'USD' && Date.parse(e.scheduledAt) > now)
    .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt))
    .slice(0, 3);
  if (error || data?.error)
    return <p role="status">Calendar unavailable. Check event risk before planning.</p>;
  if (isLoading || !now || !rows) return <p>Checking this week’s events…</p>;
  return (
    <>
      {data?.skippedCount ? <p className="warning-text">Incomplete calendar coverage</p> : null}
      {rows.length ? (
        rows.map((e) => (
          <Link className="desk-event" key={e.id} href="/calendar">
            <time>{cat(e.scheduledAt)} CAT</time>
            <strong>{e.title}</strong>
          </Link>
        ))
      ) : (
        <p>No more high-impact USD events listed this week.</p>
      )}
    </>
  );
}
function Checklist() {
  const { data, error } = useTasks();
  const open = data?.tasks.filter((t) => t.status !== 'done');
  return (
    <section className="card desk-panel">
      <h2>
        <CheckCircle2 size={18} />
        Open tasks
        <Link href="/tasks" aria-label="Manage tasks">
          <ArrowUpRight size={18} />
        </Link>
      </h2>
      {error ? (
        <p>Tasks unavailable</p>
      ) : !open ? (
        <p>Loading tasks…</p>
      ) : open.length ? (
        open.slice(0, 3).map((t) => (
          <Link href="/tasks" key={t.id} className="desk-line">
            <strong>{t.title}</strong>
            <span>{t.dueAt ? cat(t.dueAt) + ' CAT' : t.priority}</span>
          </Link>
        ))
      ) : (
        <Link className="desk-textlink" href="/tasks">
          Add a preparation task <ChevronRight size={15} />
        </Link>
      )}
    </section>
  );
}
export default function OverviewPage() {
  const [selected, select] = useState<InstrumentSymbol>('XAU/USD');
  const [frame, setFrame] = useState<Timeframe>('1h');
  const quotes = useMarketQuotes();
  const candles = useCandles(selected, frame, 80);
  const { data: auth } = useAuthStatus();
  const series = candles.data?.series;
  const last = series?.candles.at(-1);
  const precision = selected === 'XAU/USD' ? 2 : 5;
  return (
    <div className="desk-home">
      <div className="desk-assets" role="group" aria-label="Chart instrument">
        {assets.map(([symbol, name, mark]) => {
          const q = quotes.data?.quotes.find((x) => x.instrument === symbol);
          return (
            <button
              key={symbol}
              aria-pressed={selected === symbol}
              type="button"
              onClick={() => select(symbol)}
              title={q ? q.provider.displayName + ' · ' + cat(q.observedAt) + ' CAT' : name}
            >
              <span aria-hidden="true" className="desk-coin">
                {mark}
              </span>
              <span>
                <strong>{symbol}</strong>
                <small>{name}</small>
              </span>
              <span>
                <b>{q ? q.mid.toFixed(symbol === 'XAU/USD' ? 2 : 5) : '—'}</b>
                <small>
                  {quotes.error
                    ? 'Offline'
                    : q
                      ? (q.stale ? 'Stale' : q.quality) + ' · ' + q.ageSeconds + 's'
                      : quotes.isLoading
                        ? 'Loading'
                        : 'No quote'}
                </small>
              </span>
            </button>
          );
        })}
      </div>
      <div className="desk-panels">
        <div className="desk-column">
          <section className="card desk-chart">
            <div className="desk-line">
              <h2>{selected}</h2>
              <div className="segmented" role="group" aria-label="Chart interval">
                {(['1h', '4h', '1d', '1wk'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    aria-pressed={frame === f}
                    className={'segmented-item ' + (f === frame ? 'active' : '')}
                    onClick={() => setFrame(f)}
                  >
                    {f}
                  </button>
                ))}
              </div>
            </div>
            <div className="desk-line">
              <p>
                {series?.proxy ? 'GC=F proxy' : (series?.quality ?? 'Reference chart')} ·{' '}
                {series?.provider.displayName ?? 'Awaiting data'}
              </p>
              <Link
                className="desk-textlink"
                href={{ pathname: '/markets', query: { symbol: selected, frame } }}
              >
                Charts <ArrowUpRight size={15} />
              </Link>
            </div>
            {candles.error ? (
              <div className="desk-empty" role="alert">
                Chart unavailable
                <button className="btn" onClick={() => void candles.mutate()}>
                  <RefreshCw size={15} />
                  Retry
                </button>
              </div>
            ) : series && last ? (
              <>
                <PriceChart
                  key={selected + frame}
                  series={series}
                  pricePrecision={precision}
                  tickSize={10 ** -precision}
                />
                <div className="desk-line">
                  <p>Last bar · {cat(last.time)} CAT</p>
                  <span>
                    {last.complete ? 'Closed' : 'Forming'} · {last.close.toFixed(precision)}
                  </span>
                </div>
              </>
            ) : (
              <div className="desk-empty">
                {candles.isLoading ? 'Loading chart…' : 'No candles available'}
              </div>
            )}
          </section>
          <Checklist />
        </div>
        <div className="desk-column">
          <section className="card desk-panel">
            <h2>
              <Radio size={18} />
              MT5 demo
              <Link href="/mt5" aria-label="MT5 connections">
                <ArrowUpRight size={18} />
              </Link>
            </h2>
            {auth?.mode === 'session' && auth.authenticated && auth.user ? (
              <Monitor key={auth.user.id} />
            ) : (
              <Link className="desk-textlink" href="/mt5">
                Check connection <ChevronRight size={15} />
              </Link>
            )}
          </section>
          <section className="card desk-panel">
            <h2>
              <CalendarDays size={18} />
              High-impact USD
              <Link href="/calendar" aria-label="View calendar">
                <ArrowUpRight size={18} />
              </Link>
            </h2>
            <Agenda />
          </section>
          <Sessions />
          <Link className="btn btn-primary desk-plan" href="/planner">
            <Target size={18} />
            Plan a trade
          </Link>
        </div>
      </div>
    </div>
  );
}
