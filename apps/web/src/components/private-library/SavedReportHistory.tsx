'use client';

import type { InstrumentSymbol, Timeframe } from '@atc/shared';
import Link from 'next/link';
import { useId } from 'react';
import { useCopilotHistory } from '@/lib/hooks';
import styles from './private-library.module.css';

export function SavedReportHistory({ instrument, timeframe }: {
  instrument: InstrumentSymbol;
  timeframe: Timeframe;
}) {
  const { data, error, isLoading, refetch } = useCopilotHistory(instrument, timeframe, 5);
  const heading = useId();

  return (
    <section className={`history-panel card ${styles.panel}`} aria-labelledby={heading}>
      <div className="card-header">
        <h3 className="card-title" id={heading}>Recent Analyses</h3>
        <span className="badge">{instrument} · {timeframe}</span>
      </div>
      <div className="card-body stack">
        {error ? (
          <>
            <p className="banner error" role="alert">Could not load saved analyses.</p>
            <div><button type="button" className="btn btn-secondary" onClick={() => void refetch()}>Retry history</button></div>
          </>
        ) : isLoading || !data ? (
          <p role="status">Loading saved analyses…</p>
        ) : data.reports.length === 0 ? (
          <p>No saved analyses for this instrument and timeframe.</p>
        ) : (
          <>
            <p>Copy a saved scenario ID to <Link className="btn-link" href="/knowledge#reviewed-outcome">record a private outcome</Link>.</p>
            <ul className="history-list">
              {data.reports.map((report) => {
                // The history endpoint returns the stored ID even though the shared hook type omits it.
                const scenarioId = 'id' in report && typeof report.id === 'string' ? report.id : null;
                return (
                  <li className="history-item" key={scenarioId || `${report.input_hash}:${report.generated_at}`}>
                    <div className={`stack ${styles.historyEntry}`}>
                      <div className={styles.actions}>
                        <time dateTime={report.generated_at}>{report.generated_at}</time>
                        <span className="model-badge">{report.model || 'Fallback'}</span>
                      </div>
                      {report.summary ? <p>{report.summary}</p> : null}
                      <dl>
                        <dt className="label">Saved scenario ID</dt>
                        <dd>{scenarioId ? <code>{scenarioId}</code> : 'Not available for this report'}</dd>
                      </dl>
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </section>
  );
}
