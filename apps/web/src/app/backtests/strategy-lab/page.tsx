'use client';

import { useMemo, useRef, useState } from 'react';
import { ArrowUpRight, FileJson, FlaskConical, Lock, ShieldCheck, X } from 'lucide-react';
import { BacktestTabs } from '../BacktestTabs';
import {
  MAX_REPORT_BYTES,
  PARTITIONS,
  STRATEGIES,
  SCENARIOS,
  parseReport,
  metrics,
  curve,
  coverage,
  screening,
  type LabReport,
  type LabRow,
  type Partition,
  type Scenario,
  type Strategy,
} from './report';
import styles from './lab.module.css';

const STRATEGY: Record<Strategy, string> = {
  breakout: 'ATC-001 Breakout',
  retest: 'ATC-001 Retest',
  breakout20: '20-bar benchmark',
};
const SCENARIO: Record<Scenario, string> = {
  baseline: 'Frozen baseline',
  'spread-tight': 'Tight spread filter',
  'spread-wide': 'Wide spread filter',
  'slippage-stress': 'Slippage stress',
  'commission-stress': 'Commission stress',
  'latency-stress': 'Latency stress',
  'stop-buffer-wide': 'Wider stop buffer',
  'target-1R': '1R target',
  'target-3R': '3R target',
};
const PERIOD: Record<Partition, string> = { train: 'Training', holdout: 'Holdout' };
const fmt = (value: number | null, suffix = '') =>
  value === null
    ? '—'
    : value.toLocaleString('en-US', { maximumFractionDigits: 2, minimumFractionDigits: 2 }) +
      suffix;
const day = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 16).replace('T', ' ');
const signed = (n: number | null) =>
  n === null ? 'neutral' : n > 0 ? 'positive' : n < 0 ? 'negative' : 'neutral';

function Stat({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className={styles.stat}>
      <span>{label}</span>
      <strong data-tone={tone}>{value}</strong>
    </div>
  );
}
function Panel({
  title,
  children,
  detail,
}: {
  title: string;
  children: React.ReactNode;
  detail?: string;
}) {
  return (
    <section className={styles.panel}>
      <header className={styles.panelHead}>
        <h3>{title}</h3>
        {detail && <span>{detail}</span>}
      </header>
      {children}
    </section>
  );
}
function TableScroll({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className={styles.tableScroll} role="region" aria-label={label} tabIndex={0}>
      {children}
    </div>
  );
}

function CurveChart({ rows, drawdown }: { rows: LabRow[]; drawdown: boolean }) {
  const points = useMemo(() => curve(rows), [rows]);
  if (points.length === 1)
    return <div className={styles.noData}>No closed trades in this selection.</div>;
  const field = drawdown ? 'drawdown' : 'net',
    values = points.map((p) => (drawdown ? -p[field] : p[field]));
  let min = 0,
    max = 0;
  for (const v of values) {
    min = Math.min(min, v);
    max = Math.max(max, v);
  }
  if (min === max) {
    min = -1;
    max = 1;
  }
  const pad = (max - min) * 0.08;
  min -= pad;
  max += pad;
  const left = 54,
    right = 450,
    top = 19,
    bottom = 176;
  const x = (i: number) => left + ((right - left) * i) / (points.length - 1);
  const y = (v: number) => bottom - ((bottom - top) * (v - min)) / (max - min);
  // Preserve extrema within each bucket instead of averaging away a large loss.
  const step = Math.max(1, Math.ceil(values.length / 260));
  const kept = [0];
  for (let i = 1; i < values.length - 1; i += step) {
    let lo = i,
      hi = i;
    for (let j = i + 1; j < Math.min(i + step, values.length - 1); j++) {
      if (values[j]! < values[lo]!) lo = j;
      if (values[j]! > values[hi]!) hi = j;
    }
    kept.push(...[...new Set([lo, hi])].sort((a, b) => a - b));
  }
  kept.push(values.length - 1);
  const line = kept.map((i) => x(i).toFixed(2) + ',' + y(values[i]!).toFixed(2)).join(' ');
  const color = drawdown ? 'var(--negative)' : 'var(--accent)';
  return (
    <figure className={styles.figure}>
      <svg
        viewBox="0 0 470 210"
        role="img"
        aria-label={
          drawdown
            ? 'Realized drawdown in R by closed trade'
            : 'Cumulative realized R by closed trade'
        }
      >
        {[min + pad, 0, max - pad]
          .filter((v, i, a) => a.indexOf(v) === i)
          .map((v) => (
            <g key={v}>
              <line
                x1={left}
                x2={right}
                y1={y(v)}
                y2={y(v)}
                stroke="var(--border-strong)"
                strokeDasharray={v === 0 ? '0' : '4 5'}
              />
              <text
                x={left - 7}
                y={y(v) + 4}
                textAnchor="end"
                fill="var(--text-muted)"
                fontSize="13"
              >
                {fmt(v)}R
              </text>
            </g>
          ))}
        <polygon
          points={left + ',' + y(0) + ' ' + line + ' ' + right + ',' + y(0)}
          fill={color}
          opacity=".08"
        />
        <polyline
          points={line}
          fill="none"
          stroke={color}
          strokeWidth="2.4"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
        <circle cx={right} cy={y(values.at(-1)!)} r="3" fill={color} />
        <text x={left} y="199" fill="var(--text-muted)" fontSize="13">
          Trade 0
        </text>
        <text x={right} y="199" textAnchor="end" fill="var(--text-muted)" fontSize="13">
          Trade {points.length - 1}
        </text>
      </svg>
      <figcaption>
        {drawdown
          ? 'Decline from the realized running peak, shown below zero.'
          : 'Accumulated net R in exit order; not account equity.'}{' '}
        {points.length - 1} closed trades.
      </figcaption>
    </figure>
  );
}
function Breakdown({ rows, field }: { rows: LabRow[]; field: 'session' | 'regime' }) {
  const groups = useMemo(() => {
    const map = new Map<string, LabRow[]>();
    for (const row of rows) {
      const list = map.get(row[field]) ?? [];
      list.push(row);
      map.set(row[field], list);
    }
    return [...map]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, group]) => ({ key, ...metrics(group) }));
  }, [rows, field]);
  if (!groups.length)
    return <div className={styles.noData}>No opportunities in this selection.</div>;
  const max = Math.max(1, ...groups.map((g) => Math.abs(g.netR ?? 0)));
  return (
    <div className={styles.breakdown}>
      {groups.map((g) => (
        <div key={g.key} className={styles.breakdownRow}>
          <div>
            <strong>{g.key.replaceAll('-vol', ' volatility')}</strong>
            <small>
              {g.closed} closed · {g.unresolved} unresolved
            </small>
          </div>
          <div className={styles.barTrack} aria-hidden="true">
            <i
              data-tone={signed(g.netR)}
              style={{
                width: (Math.abs(g.netR ?? 0) / max) * 50 + '%',
                left:
                  g.netR !== null && g.netR < 0 ? 50 - (Math.abs(g.netR) / max) * 50 + '%' : '50%',
              }}
            />
          </div>
          <b data-tone={signed(g.netR)}>{fmt(g.netR, 'R')}</b>
        </div>
      ))}
    </div>
  );
}

function Dashboard({ report }: { report: LabReport }) {
  const [strategy, setStrategy] = useState<Strategy>('breakout');
  const [scenario, setScenario] = useState<Scenario>('baseline');
  const [partition, setPartition] = useState<Partition>('holdout');
  const [horizon, setHorizon] = useState(0);
  const c = useMemo(() => coverage(report), [report]);
  const e = report.evaluations.find((x) => x.id === scenario)!;
  const from = horizon === 0 ? c.first : c.last - horizon * 86400;
  const rows = useMemo(
    () => e.rows[partition].filter((r) => r.kind === strategy && r.signalTime >= from),
    [e, partition, strategy, from],
  );
  const m = useMemo(() => metrics(rows), [rows]);
  const comparison = useMemo(
    () =>
      report.evaluations.map((x) => ({
        id: x.id,
        train: metrics(x.rows.train.filter((r) => r.kind === strategy && r.signalTime >= from)),
        holdout: metrics(x.rows.holdout.filter((r) => r.kind === strategy && r.signalTime >= from)),
      })),
    [report, strategy, from],
  );
  const max = Math.max(
    1,
    ...comparison.flatMap((x) => [Math.abs(x.train.netR ?? 0), Math.abs(x.holdout.netR ?? 0)]),
  );
  const gate = useMemo(() => screening(report, strategy), [report, strategy]);
  const baseline = report.plan.baseline;
  return (
    <>
      <section className={styles.overview}>
        <div className={styles.overviewHead}>
          <div>
            <span className={styles.eyebrow}>MT5 historical research</span>
            <h2>
              {report.symbol} <span>M5</span>
            </h2>
            <p>
              {day(c.first)} → {day(c.last)} UTC · {report.runs.length} export{' '}
              {report.runs.length === 1 ? 'window' : 'windows'}
            </p>
          </div>
          <span className={styles.status} data-tone="warning">
            {baseline.mode === 'strict' ? 'Strict report · unverified' : 'Exploratory · unverified'}
          </span>
        </div>
        <div className={styles.stats}>
          <Stat label="Broker ticks" value={c.ticks.toLocaleString('en-US')} />
          <Stat label="Closed bars" value={c.bars.toLocaleString('en-US')} />
          <Stat label="Detector events" value={c.events.toLocaleString('en-US')} />
          <Stat label="Observed span" value={fmt(c.observedDays, ' days')} />
        </div>
        <div className={styles.horizons}>
          <span>Declared range coverage</span>
          {c.horizons.map((h) => (
            <span key={h.days} className={styles.coverageChip} data-covered={h.covered}>
              {h.days}d · {h.covered ? 'Available' : 'Missing'}
            </span>
          ))}
        </div>
        <p className={styles.note}>
          Recorded timestamps and fingerprints are not independently verified by this viewer.{' '}
          {c.contiguous
            ? 'Declared export ranges are contiguous.'
            : 'Declared export ranges contain gaps.'}{' '}
          Training ends before the embargo; holdout starts {day(report.plan.splitUtc)} UTC.
        </p>
      </section>
      <section className={styles.controls} aria-label="Research filters">
        <label>
          Strategy
          <select value={strategy} onChange={(ev) => setStrategy(ev.target.value as Strategy)}>
            {STRATEGIES.map((k) => (
              <option key={k} value={k}>
                {STRATEGY[k]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Scenario
          <select value={scenario} onChange={(ev) => setScenario(ev.target.value as Scenario)}>
            {SCENARIOS.map((k) => (
              <option key={k} value={k}>
                {SCENARIO[k]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Coverage
          <select value={horizon} onChange={(ev) => setHorizon(Number(ev.target.value))}>
            <option value={0}>All available data</option>
            {c.horizons.map((h) => (
              <option key={h.days} value={h.days} disabled={!h.covered}>
                {h.days} days{h.covered ? '' : ' (missing)'}
              </option>
            ))}
          </select>
        </label>
        <div className={styles.partition}>
          <span>Partition</span>
          <div>
            {PARTITIONS.map((p) => (
              <button
                type="button"
                key={p}
                aria-pressed={partition === p}
                onClick={() => setPartition(p)}
              >
                {PERIOD[p]}
              </button>
            ))}
          </div>
        </div>
      </section>
      <details className={styles.assumptions}>
        <summary>Execution assumptions · {SCENARIO[scenario]}</summary>
        <div className={styles.stats}>
          <Stat label="Entry delay" value={e.config.delayMs + ' ms'} />
          <Stat label="Adverse slippage" value={e.config.slippageTicks + ' ticks'} />
          <Stat label="Maximum spread" value={e.config.maxSpreadTicks + ' ticks'} />
          <Stat label="Round-trip commission / oz" value={'$' + fmt(e.config.commissionPerOunce)} />
          <Stat label="Stop buffer" value={(e.config.stopBufferTicks ?? 1) + ' ticks'} />
          <Stat label="Target" value={(e.config.targetR ?? 2) + 'R'} />
        </div>
        <p className={styles.note}>
          Assumptions from the unsigned report; costs and fills are not independently verified.
          Coverage filters slice recorded outcomes and do not rerun the simulation.
        </p>
      </details>
      <section aria-label="Selected results" className={styles.results}>
        <div className={styles.sectionHeading}>
          <h2>{STRATEGY[strategy]}</h2>
          <span>
            {SCENARIO[scenario]} · {PERIOD[partition]}
            {scenario !== 'baseline' ? ' · exploratory' : ''}
          </span>
        </div>
        <div className={styles.stats}>
          <Stat label="Net realized R" value={fmt(m.netR, 'R')} tone={signed(m.netR)} />
          <Stat label="Closed trades" value={String(m.closed)} />
          <Stat label="Expectancy" value={fmt(m.expectancy, 'R')} tone={signed(m.expectancy)} />
          <Stat
            label="Max realized drawdown"
            value={fmt(m.drawdown, 'R')}
            tone={m.drawdown ? 'negative' : undefined}
          />
          <Stat label="Profit factor" value={fmt(m.profitFactor)} />
          <Stat label="Win rate" value={fmt(m.winRate, '%')} />
          <Stat label="Opportunities / skipped" value={m.opportunities + ' / ' + m.skipped} />
          <Stat
            label="Unresolved"
            value={String(m.unresolved)}
            tone={m.unresolved ? 'warning' : undefined}
          />
        </div>
        <div className={styles.two}>
          <Panel title="Cumulative realized R">
            <CurveChart rows={rows} drawdown={false} />
          </Panel>
          <Panel title="Realized drawdown">
            <CurveChart rows={rows} drawdown />
          </Panel>
        </div>
      </section>
      <Panel title="Strategy comparison" detail={SCENARIO[scenario]}>
        <TableScroll label="Strategy comparison">
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Strategy</th>
                <th>Training R</th>
                <th>Holdout R</th>
                <th>Holdout closed</th>
                <th>Holdout unresolved</th>
              </tr>
            </thead>
            <tbody>
              {STRATEGIES.map((k) => {
                const train = metrics(
                    e.rows.train.filter((r) => r.kind === k && r.signalTime >= from),
                  ),
                  test = metrics(
                    e.rows.holdout.filter((r) => r.kind === k && r.signalTime >= from),
                  );
                return (
                  <tr key={k} data-selected={strategy === k}>
                    <td>
                      <button
                        type="button"
                        className={styles.textButton}
                        onClick={() => setStrategy(k)}
                      >
                        {STRATEGY[k]} <ArrowUpRight size={13} />
                      </button>
                    </td>
                    <td data-tone={signed(train.netR)}>{fmt(train.netR, 'R')}</td>
                    <td data-tone={signed(test.netR)}>{fmt(test.netR, 'R')}</td>
                    <td>{test.closed}</td>
                    <td>{test.unresolved}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableScroll>
      </Panel>
      <Panel title="Sensitivity matrix" detail={STRATEGY[strategy]}>
        <TableScroll label="Sensitivity matrix">
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Scenario</th>
                <th>Training</th>
                <th>Holdout</th>
              </tr>
            </thead>
            <tbody>
              {comparison.map((row) => (
                <tr key={row.id} data-selected={scenario === row.id}>
                  <td>
                    <button
                      type="button"
                      className={styles.textButton}
                      onClick={() => setScenario(row.id)}
                    >
                      {SCENARIO[row.id]}
                    </button>
                  </td>
                  {PARTITIONS.map((p) => (
                    <td key={p}>
                      <div
                        className={styles.heat}
                        data-tone={signed(row[p].netR)}
                        style={
                          row[p].netR === null || row[p].netR === 0
                            ? undefined
                            : {
                                backgroundColor:
                                  'color-mix(in srgb, var(--' +
                                  (row[p].netR > 0 ? 'positive' : 'negative') +
                                  ') ' +
                                  Math.round(8 + (12 * Math.abs(row[p].netR)) / max) +
                                  '%, var(--panel-2))',
                              }
                        }
                      >
                        <strong>{fmt(row[p].netR, 'R')}</strong>
                        <small>
                          {row[p].closed} closed · {row[p].unresolved} unresolved
                        </small>
                      </div>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
        <p className={styles.note}>
          Hypothetical one-factor variations. A favorable training result does not select a
          strategy; all variants are exploratory.
        </p>
      </Panel>
      <div className={styles.two}>
        <Panel title="Session breakdown" detail="Fixed UTC buckets">
          <Breakdown rows={rows} field="session" />
        </Panel>
        <Panel title="Market regimes" detail="Past closed candles only">
          <Breakdown rows={rows} field="regime" />
        </Panel>
      </div>
      <Panel title="Research screening" detail="Frozen baseline · full report">
        <div className={styles.screenStatus}>
          <ShieldCheck size={21} />
          <div>
            <strong>
              {gate.passes
                ? 'Meets local research thresholds — not independently verified'
                : 'Not qualified'}
            </strong>
            <p>{STRATEGY[strategy]} · never authorizes live or demo automated execution.</p>
          </div>
        </div>
        <div className={styles.thresholds}>
          <Stat
            label="Min. closed / partition"
            value={String(report.plan.thresholds.minClosedPerPartition)}
          />
          <Stat
            label="Min. observed span"
            value={report.plan.thresholds.minObservedDays + ' days'}
          />
          <Stat label="Min. profit factor" value={fmt(report.plan.thresholds.minProfitFactor)} />
          <Stat label="Max. drawdown" value={fmt(report.plan.thresholds.maxDrawdownR, 'R')} />
          <Stat
            label="Max. unresolved"
            value={fmt(report.plan.thresholds.maxUnresolvedFraction * 100, '%')}
          />
        </div>
        {gate.reasons.length > 0 && (
          <ul className={styles.reasons}>
            {gate.reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        )}
        <details className={styles.details}>
          <summary>Source evidence and limitations</summary>
          <div className={styles.evidence}>
            <span>
              Historical clock: {baseline.offsetEvidence ? 'supplied, unverified' : 'missing'}
            </span>
            <span>
              Real-tick coverage: {baseline.tickEvidence ? 'supplied, unverified' : 'missing'}
            </span>
            <span>Broker costs: {baseline.costEvidence ? 'supplied, unverified' : 'missing'}</span>
            <span>Archived calendar: {baseline.calendar ? 'supplied, unverified' : 'missing'}</span>
          </div>
          <p className={styles.note}>
            This is a retrospective report viewer, not a backtest runner. The report is unsigned;
            the viewer recalculates metrics but cannot reproduce fills or authenticate raw ticks.
            Separate run and partition ledgers are not a combined portfolio.
          </p>
          {report.runs.map((run) => (
            <details key={run.id} className={styles.hashes}>
              <summary>
                Export {run.id}: {day(run.fromUtc)} – {day(run.untilUtc)}
              </summary>
              <dl>
                {Object.entries(run.sourceHashes).map(([key, value]) => (
                  <div key={key}>
                    <dt>{key}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
            </details>
          ))}
        </details>
      </Panel>
    </>
  );
}
export default function StrategyLab() {
  const [report, setReport] = useState<LabReport | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  const token = useRef(0);
  async function load(file: File | undefined) {
    if (!file) return;
    const id = ++token.current;
    setLoading(true);
    setError('');
    setReport(null);
    try {
      if (file.size > MAX_REPORT_BYTES) throw new Error('Report exceeds the 64 MB limit.');
      const parsed = parseReport(await file.text());
      if (id === token.current) {
        setReport(parsed);
        setRevision(id);
      }
    } catch (err) {
      if (id === token.current)
        setError(err instanceof Error ? err.message : 'Unable to read report.');
    } finally {
      if (id === token.current) setLoading(false);
    }
  }
  function clear() {
    token.current++;
    setReport(null);
    setError('');
    setLoading(false);
  }
  return (
    <div className={styles.lab}>
      <BacktestTabs active="lab" />
      <header className={styles.hero}>
        <div>
          <div className={styles.heroTitle}>
            <FlaskConical size={23} />
            <h2>Strategy Lab</h2>
          </div>
          <p>Explore MT5 tick simulation, compare strategies and inspect research evidence.</p>
        </div>
        <div className={styles.actions}>
          <label className={styles.importButton}>
            <FileJson size={18} />
            {loading ? 'Reading…' : report ? 'Replace report' : 'Open report'}
            <input
              type="file"
              accept=".json,application/json"
              aria-label="Open benchmark JSON report"
              disabled={loading}
              onChange={(ev) => {
                const file = ev.currentTarget.files?.[0];
                ev.currentTarget.value = '';
                void load(file);
              }}
            />
          </label>
          {(report || loading) && (
            <button className={styles.clearButton} type="button" onClick={clear}>
              <X size={17} /> Clear
            </button>
          )}
        </div>
      </header>
      <p className={styles.privacy}>
        <Lock size={14} /> Local file only · no upload, database write or persistent report storage.
      </p>
      {error && (
        <div className={styles.error} role="alert">
          {error}
        </div>
      )}
      {loading && (
        <div role="status" className={styles.noData}>
          Validating report…
        </div>
      )}
      {report ? (
        <Dashboard key={revision} report={report} />
      ) : (
        !loading && (
          <section className={styles.empty}>
            <div className={styles.emptyIcon}>
              <FileJson size={32} />
            </div>
            <h3>Open a benchmark report</h3>
            <p>
              Choose the ATC-BENCHMARK/1 JSON generated by the offline research runner. Your results
              will appear here.
            </p>
            <div className={styles.emptySteps}>
              <span>MT5 tick export</span>
              <span>Offline benchmark</span>
              <span>Strategy Lab</span>
            </div>
            <small>No sample trades or fabricated chart data are displayed.</small>
          </section>
        )
      )}
    </div>
  );
}
