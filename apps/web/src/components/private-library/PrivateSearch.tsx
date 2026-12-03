'use client';

import { useId, useState, type FormEvent } from 'react';
import { isPrivateAuthError, privateErrorMessage, type Citation, type PrivateApi } from './private-api';
import { searchReviewed } from './private-workflow';
import { usePrivateTask } from './usePrivateTask';
import styles from './private-library.module.css';

type SearchState =
  | { kind: 'idle' | 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'success'; results: Citation[] };

export function PrivateSearch({
  api, onUnauthorized, instrument = '',
}: { api: PrivateApi; onUnauthorized: () => void; instrument?: string }) {
  const id = useId();
  const start = usePrivateTask();
  const [query, setQuery] = useState(instrument);
  const [state, setState] = useState<SearchState>({ kind: 'idle' });
  const busy = state.kind === 'loading';

  async function search(event: FormEvent) {
    event.preventDefault();
    if (!query.trim()) return;
    const task = start();
    if (!task) return;
    setState({ kind: 'loading' });
    try {
      const results = await searchReviewed(api, query, task.signal);
      if (!task.signal.aborted) setState({ kind: 'success', results });
    } catch (error) {
      if (task.signal.aborted) return;
      if (isPrivateAuthError(error)) onUnauthorized();
      else setState({ kind: 'error', message: privateErrorMessage(error, 'Local search failed. Try again.') });
    } finally {
      task.finish();
    }
  }

  return (
    <section className={`card ${styles.panel}`} aria-labelledby={`${id}-title`}>
      <div className="card-header"><h3 className="card-title" id={`${id}-title`}>Search reviewed sources{instrument ? ` · ${instrument}` : ''}</h3></div>
      <div className="card-body stack">
        <p id={`${id}-hint`}>Only reviewed, included sources are eligible. Citations stay in this panel and are not sent to GPT, reports or history.</p>
        <form className={styles.searchForm} onSubmit={search} autoComplete="off">
          <label className="field" htmlFor={`${id}-query`}>
            <span className="label">Local search terms</span>
            <input id={`${id}-query`} className="input" type="search" value={query} readOnly={busy}
              aria-describedby={`${id}-hint`} autoComplete="off" spellCheck={false} autoCorrect="off"
              onChange={(event) => {
                setQuery(event.target.value);
                setState({ kind: 'idle' });
              }} />
          </label>
          <button type="submit" className="btn btn-primary" aria-disabled={busy || !query.trim()}>Search locally</button>
        </form>
        <p role="status" className={styles.hint}>
          {busy ? 'Searching private sources…' : state.kind === 'success'
            ? state.results.length ? `${state.results.length} ${state.results.length === 1 ? 'citation' : 'citations'} found.`
              : 'No matching reviewed, included sources.'
            : ''}
        </p>
        {state.kind === 'error' ? <p role="alert" className="banner error">{state.message}</p> : null}
        {state.kind === 'success' && state.results.length ? (
          <ol className={styles.citations} aria-label="Local citations">
            {state.results.map((result, index) => (
              <li key={`${result.id}:${result.version}:${index}`}>
                <p><cite>{result.filename}</cite> <span className="badge">Version {result.version}</span></p>
                <blockquote>{result.excerpt}</blockquote>
              </li>
            ))}
          </ol>
        ) : null}
      </div>
    </section>
  );
}
