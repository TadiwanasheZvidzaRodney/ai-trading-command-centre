'use client';
import { useState } from 'react';
import { previewDemoRisk, type DemoRiskInputs } from '@atc/shared';
import type { Device } from '../../lib/mt5';
import styles from './connections.module.css';

const trim = (value: string) =>
  value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value;

export function BrokerRisk({ device, fresh }: { device: Device; fresh: boolean }) {
  const [values, setValues] = useState<DemoRiskInputs>({
    equity: '',
    riskPct: '',
    distance: '',
    commissionPerLot: '0',
    slippageTicks: '0',
  });
  const { broker: b, quote: q } = device;
  if (!b || !q) return <p>Broker specs unavailable. Use Observer 0.3.0 with a valid gold quote.</p>;
  const fields: [keyof DemoRiskInputs, string][] = [
    ['equity', 'Demo equity (' + b.accountCurrency + ')'],
    ['riskPct', 'Risk budget (%)'],
    ['distance', 'Entry to stop (USD price distance, including spread)'],
    ['commissionPerLot', 'Round-trip commission per lot (' + b.accountCurrency + ')'],
    ['slippageTicks', 'Extra slippage (ticks)'],
  ];
  const rows = [
    ['Contract size', trim(b.contractSize) + ' ' + b.baseCurrency + ' / lot'],
    [
      'Account / profit / margin',
      [b.accountCurrency, b.profitCurrency, b.marginCurrency].join(' / '),
    ],
    ['Point / tick size', q.point + ' / ' + trim(b.tickSize)],
    [
      'Tick loss / profit per lot',
      trim(b.tickValueLoss) + ' / ' + trim(b.tickValueProfit) + ' ' + b.accountCurrency,
    ],
    ['Lots · min / step / max', [b.volumeMin, b.volumeStep, b.volumeMax].map(trim).join(' / ')],
    ['Stop / freeze level', b.stopsLevel + ' / ' + b.freezeLevel + ' pts'],
  ];
  const result = previewDemoRisk(
    { broker: b, fresh, point: q.point, bid: q.tick.bid, ask: q.tick.ask },
    values,
  );
  return (
    <details>
      <summary>Broker specs &amp; demo risk</summary>
      <div className={styles.details}>
        {rows.map(([label, value]) => (
          <div key={label} className={styles.row}>
            <span>{label}</span>
            <b>{value}</b>
          </div>
        ))}
        <h3>Check a demo budget</h3>
        <p>
          Inputs stay on this device. Zero costs exclude commission and slippage. This estimate does
          not check margin, swaps or gaps.
        </p>
        {fields.map(([key, label]) => (
          <label key={key} className="field">
            {label}
            <input
              className="input"
              inputMode={key === 'slippageTicks' ? 'numeric' : 'decimal'}
              autoComplete="off"
              maxLength={21}
              value={values[key]}
              onChange={(e) => setValues({ ...values, [key]: e.target.value })}
            />
          </label>
        ))}
        <div role="status">
          {!fresh ? (
            'Waiting for a fresh, timestamped broker quote.'
          ) : !values.equity || !values.riskPct || !values.distance ? (
            'Enter equity, risk and stop distance.'
          ) : result.kind === 'unavailable' ? (
            result.message
          ) : (
            <>
              <div>
                Budget{' '}
                <b>
                  {result.budget} {result.currency}
                </b>
              </div>
              <div>
                Estimated loss at minimum volume{' '}
                <b>
                  {result.minimumLoss} {result.currency}
                </b>
              </div>
              {result.kind === 'rejected' ? (
                <strong className="negative">Rejected · minimum lot exceeds budget</strong>
              ) : (
                <strong className="positive">
                  Estimated size {result.lots} lots · loss {result.loss} {result.currency}
                </strong>
              )}
            </>
          )}
        </div>
      </div>
    </details>
  );
}
