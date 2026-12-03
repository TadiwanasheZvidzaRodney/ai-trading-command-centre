'use client';

import type { InstrumentSymbol, Timeframe } from '@atc/shared';
import { useId, useRef, useState } from 'react';
import { z } from 'zod';
import { api } from '../lib/api';

const costFields = [
  { key: 'spreadPips', label: 'Spread (pips, full bid/ask)', max: 1_000 },
  { key: 'slippagePips', label: 'Slippage (pips per fill)', max: 1_000 },
  { key: 'commissionPerLot', label: 'Commission (USD per lot per side)', max: 100_000 },
] as const;
const emptyCosts = { spreadPips: '', slippagePips: '', commissionPerLot: '' };
type CostInput = typeof emptyCosts;
type Costs = { [K in keyof CostInput]: number };

function costValue(value: string, max: number) {
  const text = value.trim();
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) && parsed <= max ? parsed : null;
}

export function parseReplayCosts(input: CostInput): Costs | null {
  const spreadPips = costValue(input.spreadPips, costFields[0].max);
  const slippagePips = costValue(input.slippagePips, costFields[1].max);
  const commissionPerLot = costValue(input.commissionPerLot, costFields[2].max);
  return spreadPips === null || slippagePips === null || commissionPerLot === null
    ? null : { spreadPips, slippagePips, commissionPerLot };
}

const count = z.number().int().nonnegative();
const split = z.object({
  scenarios: count, evaluated: count, wins: count, losses: count, breakeven: count, netPnl: z.number(),
});
const replayResult = z.object({
  source: z.object({ provider: z.string().nullable(), quality: z.string().nullable(), fetchedAt: z.string().nullable() }),
  assumptions: z.object({
    holdingPeriodBars: z.literal(1), positionSizeLots: z.literal(1), spreadPips: z.number(),
    slippagePipsPerFill: z.number(), commissionPerLotPerSideUsd: z.number(),
  }),
  summary: z.object({
    status: z.enum(['no-scenarios', 'insufficient-evidence', 'descriptive-only']),
    warning: z.string(), storedRecords: count, directionalSignals: count, nonDirectionalRecords: count,
    evaluated: count, coveragePopulation: count, minimumOutOfSampleSamples: count,
    coverage: z.enum(['none', 'sparse', 'partial', 'adequate']),
    failures: z.record(z.string(), count),
    splits: z.object({ development: split, validation: split, outOfSample: split }),
  }),
});

type Result = z.infer<typeof replayResult>;
type Context = { instrument: InstrumentSymbol; timeframe: Timeframe };

export async function requestReplay(instrument: InstrumentSymbol, timeframe: Timeframe, costs: Costs) {
  const { spreadPips, slippagePips, commissionPerLot } = costs;
  const response = await api.post<unknown>('/api/v1/copilot/evaluation', {
    instrument, timeframe, spreadPips, slippagePips, commissionPerLot,
  });
  return replayResult.parse(response);
}

const statuses = {
  'no-scenarios': 'No eligible scenarios',
  'insufficient-evidence': 'Insufficient evidence',
  'descriptive-only': 'Descriptive only',
};
const splitLabels = [
  ['development', 'Development'], ['validation', 'Validation'], ['outOfSample', 'Out of sample'],
] as const;
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

export function ReplayResults({ result: { source, assumptions, summary } }: { result: Result }) {
  const failures = Object.entries(summary.failures);
  const tableTitle = useId();
  return (
    <div className="stack">
      <p role="status"><strong>{statuses[summary.status]}</strong> · {summary.evaluated} evaluated</p>
      <p className="banner warning">{summary.warning}</p>
      <p><strong>Candle source:</strong> {source.provider ?? 'Not available'} · Quality: {source.quality ?? 'Not available'}
        {source.fetchedAt ? <> · Fetched <time dateTime={source.fetchedAt}>{source.fetchedAt}</time></> : null}
      </p>
      <p><strong>Coverage:</strong> {summary.coverage} · {summary.evaluated} of {summary.coveragePopulation} records evaluated after excluding non-directional records.</p>
      <p><strong>Assumptions:</strong> {assumptions.holdingPeriodBars} closed bar; {assumptions.positionSizeLots} lot.
        {' '}Spread: {assumptions.spreadPips} pips. Slippage: {assumptions.slippagePipsPerFill} pips per fill.
        {' '}Commission per lot per side: {money.format(assumptions.commissionPerLotPerSideUsd)}.
      </p>
      <div>
        <h4>Records and exclusions</h4>
        <p>Stored records: {summary.storedRecords} · Directional signals: {summary.directionalSignals}
          {' '}· Non-directional records: {summary.nonDirectionalRecords} · Not evaluated: {summary.storedRecords - summary.evaluated}.</p>
        <p><strong>Reported failures: {failures.reduce((total, [, value]) => total + value, 0)}</strong></p>
        {failures.length ? <ul>
          {failures.map(([reason, value]) => <li key={reason}>{reason.replace(/[_-]/g, ' ')}: {value}</li>)}
        </ul> : <p>No failures reported.</p>}
      </div>
      <h4 id={tableTitle}>Chronological split counts</h4>
      <p>The chronological “Out of sample” group is retrospective. This fixed-rule replay does not establish a pre-registered strategy or prospective validation. It does not perform walk-forward training or measure model calibration.</p>
      <div className="table-wrap" role="region" aria-labelledby={tableTitle} tabIndex={0}>
        <table aria-labelledby={tableTitle}>
          <thead><tr>
            <th scope="col">Split</th><th scope="col">Scenarios</th><th scope="col">Evaluated</th>
            <th scope="col">Wins</th><th scope="col">Losses</th><th scope="col">Breakeven</th><th scope="col">Net P/L (USD)</th>
          </tr></thead>
          <tbody>{splitLabels.map(([key, label]) => {
            const row = summary.splits[key];
            return <tr key={key}>
              <th scope="row">{label}</th><td>{row.scenarios}</td><td>{row.evaluated}</td>
              <td>{row.wins}</td><td>{row.losses}</td><td>{row.breakeven}</td>
              <td>{row.evaluated ? money.format(row.netPnl) : 'No samples'}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>
      <p>Minimum out-of-sample size for the evidence check: {summary.minimumOutOfSampleSamples} evaluated scenarios.</p>
    </div>
  );
}

export function ScenarioEvaluation({ instrument, timeframe }: Context) {
  return <Replay key={`${instrument}:${timeframe}`} instrument={instrument} timeframe={timeframe} />;
}

function Replay({ instrument, timeframe }: Context) {
  const id = useId();
  const inFlight = useRef(false);
  const [values, setValues] = useState(emptyCosts);
  const [validation, setValidation] = useState(false);
  const [state, setState] = useState<
    { kind: 'idle' | 'loading' | 'error' } | { kind: 'success'; result: Result }
  >({ kind: 'idle' });
  const busy = state.kind === 'loading';

  async function run() {
    if (inFlight.current) return;
    const costs = parseReplayCosts(values);
    if (!costs) {
      setValidation(true);
      return;
    }
    inFlight.current = true;
    setState({ kind: 'loading' });
    try {
      setState({ kind: 'success', result: await requestReplay(instrument, timeframe, costs) });
    } catch {
      setState({ kind: 'error' });
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <section className="card" aria-labelledby={`${id}-title`}>
      <div className="card-header"><h3 className="card-title" id={`${id}-title`}>Historical scenario replay</h3></div>
      <div className="card-body stack">
        <p><strong>{instrument} · {timeframe}</strong></p>
        <p>Descriptive replay of stored evidence direction using one closed bar and one lot. These are not actual trades.
          The replay does not measure forecast probability or calibration, and it does not establish profitability.</p>
        <p id={`${id}-costs`}>Enter all three costs explicitly, including any zero assumptions.</p>
        <div className="grid grid-3">
          {costFields.map(({ key, label, max }) => {
            const invalid = validation && costValue(values[key], max) === null;
            return <div className="field" key={key}>
              <label className="label" htmlFor={`${id}-${key}`}>{label}</label>
              <input id={`${id}-${key}`} className="input" type="number" inputMode="decimal" min={0} max={max} step="any"
                required value={values[key]} readOnly={busy} aria-invalid={invalid || undefined}
                aria-describedby={invalid ? `${id}-costs ${id}-${key}-error` : `${id}-costs`}
                onChange={(event) => {
                  setValues((current) => ({ ...current, [key]: event.target.value }));
                  setState({ kind: 'idle' });
                }} />
              {invalid ? <span id={`${id}-${key}-error`}>Enter a value between 0 and {max.toLocaleString('en-US')}.</span> : null}
            </div>;
          })}
        </div>
        <div><button type="button" className="btn btn-primary" aria-disabled={busy} onClick={run}>Run descriptive replay</button></div>
        {validation && !parseReplayCosts(values) ? <p role="alert" className="banner error">Enter valid values for all three costs.</p> : null}
        {busy ? <p role="status">Evaluating stored evidence…</p> : null}
        {state.kind === 'error' ? <p role="alert" className="banner error">Could not complete the replay. Keep or adjust your costs and try again.</p> : null}
        {state.kind === 'success' ? <ReplayResults result={state.result} /> : null}
      </div>
    </section>
  );
}
