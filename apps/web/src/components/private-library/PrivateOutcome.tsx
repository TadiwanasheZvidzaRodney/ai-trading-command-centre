import { useId, useState, type FormEvent } from 'react';
import { isPrivateAuthError, privateErrorMessage, type KnowledgeDocument, type PrivateApi, type ReviewedOutcome } from './private-api';
import { usePrivateTask } from './usePrivateTask';
import styles from './private-library.module.css';

type Choice = ReviewedOutcome['outcome'] | '';

export function PrivateOutcome({ api, onUnauthorized, onSaved, onSavingChange }: {
  api: PrivateApi;
  onUnauthorized: () => void;
  onSaved: (document: KnowledgeDocument) => void;
  onSavingChange: (active: boolean) => void;
}) {
  const id = useId();
  const start = usePrivateTask();
  const [scenarioId, setScenarioId] = useState('');
  const [choice, setChoice] = useState<Choice>('');
  const [note, setNote] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);
  const [state, setState] = useState<'idle' | 'loading' | 'saved'>('idle');
  const [error, setError] = useState('');
  const busy = state === 'loading';
  const ready = Boolean(scenarioId.trim() && choice && note.trim() && acknowledged);

  function edited() {
    setState('idle');
    setError('');
    setAcknowledged(false);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready || !choice) return;
    const task = start();
    if (!task) return;
    setState('loading');
    setError('');
    onSavingChange(true);
    try {
      const saved = await api.recordOutcome({ scenarioId: scenarioId.trim(), outcome: choice, note, acknowledged: true }, task.signal);
      if (task.signal.aborted) return;
      onSaved(saved);
      setScenarioId('');
      setChoice('');
      setNote('');
      setAcknowledged(false);
      setState('saved');
    } catch (cause) {
      if (task.signal.aborted) return;
      if (isPrivateAuthError(cause)) onUnauthorized();
      else {
        setError(privateErrorMessage(cause, 'Could not save this outcome. Try again.'));
        setState('idle');
      }
    } finally {
      task.finish();
      if (!task.signal.aborted) onSavingChange(false);
    }
  }

  return (
    <section id="reviewed-outcome" className={`card ${styles.panel}`} aria-labelledby={`${id}-title`}>
      <div className="card-header"><h3 className="card-title" id={`${id}-title`}>Record a reviewed outcome</h3></div>
      <form className="card-body stack" onSubmit={submit} autoComplete="off">
        <p>This records your judgement about a saved scenario, not a measured result or a trade. The note stays local and is not used to train GPT.</p>
        <label className="field" htmlFor={`${id}-scenario`}>
          <span className="label">Saved scenario ID</span>
          <input id={`${id}-scenario`} className="input" type="text" value={scenarioId}
            autoComplete="off" autoCorrect="off" spellCheck={false} readOnly={busy} required
            onChange={(event) => { setScenarioId(event.target.value); edited(); }} />
        </label>
        <label className="field" htmlFor={`${id}-choice`}>
          <span className="label">Your assessment</span>
          <select id={`${id}-choice`} className="select" value={choice} disabled={busy} required
            onChange={(event) => {
              const next = event.target.value;
              setChoice(next === 'confirmed' || next === 'invalidated' ? next : '');
              edited();
            }}>
            <option value="">Choose an assessment</option>
            <option value="confirmed">Confirmed</option>
            <option value="invalidated">Invalidated</option>
          </select>
        </label>
        <label className="field" htmlFor={`${id}-note`}>
          <span className="label">Private lesson or outcome note</span>
          <textarea id={`${id}-note`} className="textarea" value={note} rows={4} readOnly={busy}
            autoComplete="off" autoCorrect="off" spellCheck={false} required
            onChange={(event) => { setNote(event.target.value); edited(); }} />
        </label>
        <label className={styles.checkbox}>
          <input type="checkbox" checked={acknowledged} disabled={busy}
            onChange={(event) => setAcknowledged(event.target.checked)} />
          I reviewed the saved scenario and confirm that this note reflects my own judgement.
        </label>
        <div><button type="submit" className="btn btn-primary" aria-disabled={!ready || busy}>Save outcome locally</button></div>
        <p role="status" className={styles.hint}>{busy ? 'Saving local outcome…' : state === 'saved' ? 'Reviewed outcome saved locally.' : ''}</p>
        {error ? <p role="alert" className="banner error">{error}</p> : null}
      </form>
    </section>
  );
}
