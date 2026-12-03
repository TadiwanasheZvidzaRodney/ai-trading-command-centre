import { useEffect, useId, useRef, useState } from 'react';
import { isPrivateAuthError, privateErrorMessage, type PrivateApi, type ReviewVersion } from './private-api';
import styles from './private-library.module.css';

type VersionState =
  | { kind: 'closed' | 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; versions: ReviewVersion[] };

export function ReviewVersionList({ versions }: { versions: ReviewVersion[] }) {
  if (!versions.length) return <p role="status">No prior reviews.</p>;

  return (
    <ol className={styles.citations} aria-label="Prior reviews">
      {versions.map(({ revision, text, included, updatedAt }) => (
        <li key={revision}>
          <div className={styles.actions}>
            <strong>Revision {revision}</strong>
            <time dateTime={updatedAt}>{updatedAt}</time>
            <span className="badge">{included ? 'Included at this revision' : 'Excluded at this revision'}</span>
          </div>
          <blockquote>{text}</blockquote>
        </li>
      ))}
    </ol>
  );
}

export function PrivateVersions({ documentId, api, onUnauthorized }: {
  documentId: string;
  api: Pick<PrivateApi, 'versions'>;
  onUnauthorized: () => void;
}) {
  const region = useId();
  const active = useRef<AbortController | null>(null);
  const [state, setState] = useState<VersionState>({ kind: 'closed' });
  const open = state.kind !== 'closed';
  useEffect(() => () => active.current?.abort(), []);

  async function load() {
    if (active.current) return;
    const request = new AbortController();
    active.current = request;
    setState({ kind: 'loading' });
    try {
      const versions = await api.versions(documentId, request.signal);
      if (!request.signal.aborted) setState({ kind: 'ready', versions });
    } catch (error) {
      if (request.signal.aborted) return;
      if (isPrivateAuthError(error)) onUnauthorized();
      else setState({ kind: 'error', message: privateErrorMessage(error, 'Could not load prior reviews. Try again.') });
    } finally {
      if (active.current === request) active.current = null;
    }
  }

  function toggle() {
    if (!open) {
      void load();
      return;
    }
    active.current?.abort();
    active.current = null;
    setState({ kind: 'closed' });
  }

  return (
    <div className="stack">
      <div><button type="button" className="btn btn-secondary" aria-expanded={open} aria-controls={region} onClick={toggle}>
        {open ? 'Hide prior reviews' : 'View prior reviews'}
      </button></div>
      <div id={region} hidden={!open}>
        {state.kind === 'loading' ? <p role="status">Loading prior reviews…</p> : null}
        {state.kind === 'error' ? (
          <div className="stack">
            <p className="banner error" role="alert">{state.message}</p>
            <div><button type="button" className="btn btn-secondary" onClick={load}>Retry prior reviews</button></div>
          </div>
        ) : null}
        {state.kind === 'ready' ? <ReviewVersionList versions={state.versions} /> : null}
      </div>
    </div>
  );
}
