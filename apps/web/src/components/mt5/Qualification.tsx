'use client';

import { useRef, useState } from 'react';
import { qualificationBundleSchema, type QualificationBundle } from '@atc/shared';
import styles from './execution.module.css';

const cat = (utc: string) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Harare',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(utc)) + ' CAT';

export function QualificationView({ bundle }: { bundle?: QualificationBundle }) {
  const h = bundle?.historical,
    f = bundle?.forward,
    b = bundle?.broker,
    s = bundle?.shadow;
  return (
    <>
      <div className={styles.top}>
        <h3>Research qualification</h3>
        <span className="badge warn">Not qualified · Execution disabled</span>
      </div>
      {bundle ? (
        <>
          <p className={styles.note}>
            Local, independently unverified evidence collected {cat(bundle.collectedAtUtc)}. No
            account binding or execution approval is implied.
          </p>
          <div className={styles.metrics}>
            <div>
              <span>Historical archive</span>
              <strong>{h?.declaredDays} declared days</strong>
              <span>
                {h?.observedSpanDays.toFixed(2)} days observed span ·{' '}
                {h?.ticks.toLocaleString('en-GB')} exported ticks
              </span>
            </div>
            <div>
              <span>Archive integrity</span>
              <strong>{h?.chunks} chunks · Hashes matched</strong>
              <span>Not independent tick-quality evidence</span>
            </div>
            <div>
              <span>Prospective registration</span>
              <strong>
                {f?.state === 'pending' ? 'Pending at collection' : 'Evaluation required'}
              </strong>
              <span>
                {f && cat(f.startUtc)} – {f && cat(f.endUtc)}
              </span>
            </div>
            <div>
              <span>Terminal native reference</span>
              <strong>
                {b
                  ? b.profitMatches && b.marginAvailable && b.marginWithinFree
                    ? 'Reference matched'
                    : 'Incomplete or mismatch'
                  : 'Missing'}
              </strong>
              <span>
                {b
                  ? cat(b.checkedAtUtc) + ' · ' + b.syntheticDrills + '/18 synthetic drills'
                  : 'No local broker reference supplied'}
              </span>
            </div>
          </div>
          <div className={styles.gates}>
            <h4>Evidence review</h4>
            <ul>
              <li>
                <span>Independent historical clock, tick, cost and news evidence</span>
                <span className="badge warn">Open</span>
              </li>
              {h &&
                Object.entries(h.screening).map(([kind, result]) => (
                  <li key={kind}>
                    <span>{kind} screening</span>
                    <span className="badge warn">
                      {result === 'not-qualified' ? 'Not qualified' : 'Review candidate only'}
                    </span>
                  </li>
                ))}
              <li>
                <span>Forward evaluation and independent registration timestamp</span>
                <span className="badge warn">Open</span>
              </li>
              <li>
                <span>Broker risk costs, actual protection and account reconciliation</span>
                <span className="badge warn">Open</span>
              </li>
              <li>
                <span>
                  Local shadow audit {s ? '(' + s.scans + ' scans · ' + s.halts + ' halts)' : ''}
                </span>
                <span className="badge warn">{s ? 'Unauthenticated' : 'Missing'}</span>
              </li>
              <li>
                <span>Actual terminal recovery and server governance enforcement</span>
                <span className="badge warn">Open</span>
              </li>
            </ul>
          </div>
        </>
      ) : (
        <p className={styles.note}>
          No local qualification evidence loaded. Historical, prospective and live verification
          gates remain open.
        </p>
      )}
    </>
  );
}
export function Qualification() {
  const [bundle, setBundle] = useState<QualificationBundle>();
  const [error, setError] = useState('');
  const sequence = useRef(0);
  async function loadFile(file?: File) {
    const attempt = ++sequence.current;
    setBundle(undefined);
    setError('');
    if (!file) return;
    try {
      if (file.size > 65536) throw new Error('too large');
      const parsed = qualificationBundleSchema.parse(JSON.parse(await file.text()));
      if (attempt === sequence.current) setBundle(parsed);
    } catch {
      if (attempt === sequence.current)
        setError(
          'Invalid qualification evidence. Select a collector-generated JSON bundle (up to 64 KB).',
        );
    }
  }
  return (
    <details className={styles.panel}>
      <summary>Qualification and evidence</summary>
      <QualificationView bundle={bundle} />
      <label className={styles.selector}>
        Load local evidence bundle
        <input
          className="input"
          type="file"
          accept=".json,application/json"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            void loadFile(file);
          }}
        />
      </label>
      <p className={styles.note}>
        The file stays in this browser view; it is not uploaded, persisted or used to change any
        safety gate.
      </p>
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
