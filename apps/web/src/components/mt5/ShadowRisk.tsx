'use client';

import { useState, useEffect, useRef } from 'react';
import { Calculator, LockKeyhole } from 'lucide-react';
import {
  shadowRiskRequest,
  shadowRiskResponse,
  shadowRiskPolicy,
  type ShadowRiskRequest,
  type ShadowRiskResponse,
} from '@atc/shared';
import { api } from '../../lib/api';
import styles from './execution.module.css';

const empty: ShadowRiskRequest = {
  riskPct: '',
  stopPrice: '',
  roundTripCostsPerLot: '',
  adverseSlippageTicks: '',
};
export function RiskOutcome({
  response,
  current,
}: {
  response: ShadowRiskResponse;
  current: boolean;
}) {
  if (!current) return <p role="status">Preview expired. Recalculate from current broker data.</p>;
  const { result } = response;
  if (result.kind === 'unavailable')
    return (
      <p role="alert" className="muted">
        {result.message}
      </p>
    );
  const amount = (n: string) => n + ' ' + result.accountCurrency;
  return (
    <div className={styles.panel} aria-live="polite">
      <div className={styles.metrics}>
        <div>
          <span>Risk capital (lower of equity/balance)</span>
          <strong>{amount(result.capital)}</strong>
        </div>
        <div>
          <span>Hypothetical loss budget</span>
          <strong>{amount(result.budget)}</strong>
        </div>
        <div>
          <span>Minimum-lot estimated loss</span>
          <strong>{amount(result.minimumLoss)}</strong>
        </div>
        <div>
          <span>Reported free margin</span>
          <strong>{amount(result.freeMargin)}</strong>
        </div>
        <div>
          <span>Ask entry / stop</span>
          <strong>
            {result.entry} / {result.stop}
          </strong>
        </div>
        <div>
          <span>Spread</span>
          <strong>{result.spreadTicks} ticks</strong>
        </div>
      </div>
      {result.kind === 'rejected' ? (
        <strong className="negative">Rejected — minimum lot exceeds the loss budget</strong>
      ) : (
        <div className={styles.confirm}>
          <div>
            <span className="muted">Hypothetical volume, not an order</span>
            <br />
            <strong>{result.lots} lots</strong>
          </div>
          <div>
            <span className="muted">Modeled loss</span>
            <br />
            <strong>{amount(result.loss)}</strong>
          </div>
          <span className="badge warn">
            <LockKeyhole size={14} /> Not qualified
          </span>
        </div>
      )}
      <p className={styles.note}>
        Quote: {response.quoteAtUtc ?? 'Unknown'} · Account: {response.accountAtUtc ?? 'Unknown'} ·
        UTC
      </p>
      <p className={styles.note}>
        Costs are supplied assumptions. Required margin, pending orders, daily-loss budget, gaps and
        protection are not verified.
      </p>
    </div>
  );
}
export function ShadowRisk({
  deviceId,
  deviceFresh,
  accountCurrency,
}: {
  deviceId: string;
  deviceFresh: boolean;
  accountCurrency?: string;
}) {
  const [values, setValues] = useState<ShadowRiskRequest>(empty);
  const [result, setResult] = useState<ShadowRiskResponse | null>(null);
  const [expired, setExpired] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const request = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      request.current++;
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const parsed = shadowRiskRequest.safeParse(values);
  const currency = accountCurrency ?? 'account currency';
  const fields: { key: keyof ShadowRiskRequest; label: string; mode: 'numeric' | 'decimal' }[] = [
    {
      key: 'riskPct',
      label: 'Hypothetical risk (%) · cap ' + shadowRiskPolicy.maxRiskPct + '%',
      mode: 'decimal',
    },
    { key: 'stopPrice', label: 'Stop price (USD)', mode: 'decimal' },
    {
      key: 'roundTripCostsPerLot',
      label: 'Round-trip commission and fees per lot (' + currency + ')',
      mode: 'decimal',
    },
    { key: 'adverseSlippageTicks', label: 'Combined adverse slippage (ticks)', mode: 'numeric' },
  ];
  async function calculate() {
    if (!parsed.success || !deviceFresh || busy) return;
    const id = ++request.current;
    const began = performance.now();
    setBusy(true);
    setResult(null);
    setExpired(false);
    setNotice('');
    if (timer.current) clearTimeout(timer.current);
    try {
      const response = shadowRiskResponse.parse(
        await api.post(
          '/api/v1/mt5/devices/' + encodeURIComponent(deviceId) + '/shadow-risk',
          parsed.data,
        ),
      );
      if (request.current !== id) return;
      if (JSON.stringify(response.assumptions) !== JSON.stringify(parsed.data))
        throw new Error('Assumptions mismatch');
      setResult(response);
      if (response.quoteAtUtc && response.accountAtUtc) {
        const checked = Date.parse(response.checkedAtUtc);
        const remaining = Math.min(
          shadowRiskPolicy.maxQuoteAgeMs - (checked - Date.parse(response.quoteAtUtc)),
          shadowRiskPolicy.maxJournalAgeMs - (checked - Date.parse(response.accountAtUtc)),
        );
        timer.current = setTimeout(
          () => setExpired(true),
          Math.max(0, remaining - (performance.now() - began) - 1000),
        );
      }
    } catch {
      if (request.current === id)
        setNotice('Risk preview unavailable. Check your session and Observer.');
    } finally {
      if (request.current === id) setBusy(false);
    }
  }
  function update(key: keyof ShadowRiskRequest, value: string) {
    setValues((v) => ({ ...v, [key]: value }));
    setResult(null);
    setNotice('');
    setExpired(false);
    request.current++;
    if (timer.current) clearTimeout(timer.current);
    setBusy(false);
  }
  return (
    <details className={styles.gates}>
      <summary>
        <Calculator size={16} /> &nbsp; Broker-aware shadow risk preview
      </summary>
      <div className={styles.panel}>
        <p className={styles.note}>
          Long ATC-001 scenario only. Uses current demo account and broker snapshots. Enter all
          assumptions, including an explicit zero if a cost is excluded.
        </p>
        <form
          className={styles.panel}
          onSubmit={(e) => {
            e.preventDefault();
            void calculate();
          }}
        >
          <div className={styles.riskFields}>
            {fields.map(({ key, label, mode }) => (
              <label className="field" key={key}>
                {label}
                <input
                  className="input"
                  autoComplete="off"
                  inputMode={mode}
                  value={values[key]}
                  maxLength={21}
                  required
                  onChange={(e) => update(key, e.target.value)}
                />
              </label>
            ))}
          </div>
          <div className={styles.row}>
            <button
              className="btn btn-primary"
              type="submit"
              disabled={!deviceFresh || !parsed.success || busy}
            >
              {busy ? 'Calculating…' : 'Calculate hypothetical size'}
            </button>
            <span className="badge warn">Execution disabled</span>
          </div>
        </form>
        {!deviceFresh ? (
          <p role="status">Waiting for a fresh Observer quote.</p>
        ) : notice ? (
          <p role="alert">{notice}</p>
        ) : result ? (
          <RiskOutcome response={result} current={!expired} />
        ) : null}
      </div>
    </details>
  );
}
