import { useId, useRef, useState, type ReactNode } from 'react';
import { isRevisionConflict, privateErrorMessage, type KnowledgeDocument, type ReviewUpdate } from './private-api';
import { inclusionChange, reviewChange } from './private-workflow';
import styles from './private-library.module.css';

export function PrivateDocument({
  doc, update, remove, reload, children,
}: {
  doc: KnowledgeDocument;
  update: (id: string, change: ReviewUpdate) => Promise<KnowledgeDocument | undefined>;
  remove: (id: string) => Promise<void>;
  reload: (id: string) => Promise<KnowledgeDocument | undefined>;
  children?: ReactNode;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(doc.reviewedText ?? doc.extractedText);
  const [pending, setPending] = useState<'save' | 'delete' | 'reload' | null>(null);
  const [conflict, setConflict] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; message: string }>();
  const [deleteError, setDeleteError] = useState('');
  const inclusion = inclusionChange(doc);
  const dirty = text !== (doc.reviewedText ?? doc.extractedText);
  const review = reviewChange(text, doc.revision);
  const canReview = review && (doc.status === 'needs_review' || !inclusion || dirty);
  const busy = pending !== null;
  const extractionLabel = doc.mimeType.startsWith('image/') ? 'Original OCR text'
    : doc.mimeType === 'application/pdf' ? 'Original PDF extraction' : 'Original extracted text';

  async function save(change: ReviewUpdate, isReview: boolean) {
    if (busy || conflict) return;
    setPending('save');
    setFeedback(undefined);
    try {
      const saved = await update(doc.id, change);
      if (!saved) return;
      if (isReview) setText(saved.reviewedText ?? saved.extractedText);
      setFeedback({ error: false, message: isReview ? 'Review saved.' : 'Search inclusion updated.' });
    } catch (error) {
      if (isRevisionConflict(error)) setConflict(true);
      setFeedback({ error: true, message: privateErrorMessage(error, 'Could not save this document. Try again.') });
    } finally {
      setPending(null);
    }
  }

  async function confirmDelete() {
    if (busy || conflict) return;
    setPending('delete');
    setDeleteError('');
    try {
      await remove(doc.id);
    } catch (error) {
      setDeleteError(privateErrorMessage(error, 'Could not delete this document. Try again.'));
    } finally {
      setPending(null);
    }
  }

  async function reloadLatest() {
    if (busy) return;
    setPending('reload');
    try {
      const latest = await reload(doc.id);
      if (!latest) return;
      setText(latest.reviewedText ?? latest.extractedText);
      setConflict(false);
      setFeedback({ error: false, message: 'Latest version loaded.' });
      editor.current?.focus();
    } catch (error) {
      setFeedback({ error: true, message: privateErrorMessage(error, 'Could not reload the latest document. Try again.') });
    } finally {
      setPending(null);
    }
  }

  return (
    <article className={styles.document} aria-labelledby={`${id}-title`}>
      <header className={styles.actions}>
        <h4 id={`${id}-title`}>{doc.filename}</h4>
        <span className="badge">{doc.status === 'reviewed' ? 'Reviewed' : 'Needs review'}</span>
        <span className="badge">{inclusion && doc.included ? 'Included in search' : 'Excluded from search'}</span>
      </header>
      {!doc.extractedText.trim() && doc.status === 'needs_review' ? (
        <p className="banner warning">No extracted text is available. Enter verified text manually or upload another copy.</p>
      ) : null}
      <div className={styles.reviewFields}>
        <label className="field" htmlFor={`${id}-original`}>
          <span className="label">{extractionLabel} (read-only) — {doc.filename}</span>
          <textarea id={`${id}-original`} className="textarea" value={doc.extractedText} readOnly
            autoComplete="off" autoCorrect="off" spellCheck={false} />
        </label>
        <label className="field" htmlFor={`${id}-text`}>
          <span className="label">{doc.status === 'reviewed' ? 'Reviewed correction' : 'Correction to review'} — {doc.filename}</span>
          <textarea ref={editor} id={`${id}-text`} className="textarea" value={text} readOnly={busy || conflict}
            autoComplete="off" autoCorrect="off" spellCheck={false} aria-describedby={`${id}-help`}
            onChange={(event) => {
              setText(event.target.value);
              setFeedback(undefined);
            }} />
        </label>
      </div>
      <p id={`${id}-help`} className={styles.hint}>
        Verify the correction before marking it reviewed. Your changes do not alter the original extraction.
        Saving a review keeps it excluded until you include it separately.
        {dirty && doc.included && inclusion ? ' Until then, search can still return the previously saved version.' : ''}
      </p>
      <div className={styles.actions}>
        <button type="button" className="btn btn-primary" aria-disabled={busy || conflict || !canReview}
          onClick={() => canReview && void save(review, true)}>
          {doc.status === 'reviewed' ? 'Save as reviewed' : 'Mark reviewed'}
        </button>
        {inclusion ? (
          <button type="button" className="btn btn-secondary" aria-disabled={busy || conflict || (dirty && !doc.included)}
            onClick={() => (!dirty || doc.included) && void save(inclusion, false)}>
            {doc.included ? 'Exclude from local search' : 'Include in local search'}
          </button>
        ) : null}
        <button ref={deleteButton} type="button" className="btn btn-danger" aria-disabled={busy || conflict}
          aria-label={`Delete ${doc.filename}`}
          onClick={() => {
            if (busy || conflict) return;
            setDeleteError('');
            dialog.current?.showModal();
          }}>Delete</button>
        {conflict ? <button type="button" className="btn btn-secondary" aria-disabled={busy} onClick={reloadLatest}>
          Reload document and discard edits
        </button> : null}
      </div>
      <p role="status" className={styles.hint}>{pending === 'save' ? 'Saving…' : pending === 'reload' ? 'Reloading…' : feedback && !feedback.error ? feedback.message : ''}</p>
      {feedback?.error ? <p role="alert" className="banner error">{feedback.message}</p> : null}
      {children}

      <dialog ref={dialog} className={styles.dialog} aria-labelledby={`${id}-delete`} aria-describedby={`${id}-confirm`}
        onCancel={(event) => { if (busy) event.preventDefault(); }}
        onClose={() => deleteButton.current?.focus()}>
        <div className="stack">
          <h4 id={`${id}-delete`}>Delete private document?</h4>
          <p id={`${id}-confirm`}><strong>{doc.filename}</strong> and its saved text will be removed from the local library. This cannot be undone.</p>
          <div className={styles.actions}>
            {/* Focus the least destructive action when opening the native modal. */}
            <button type="button" className="btn btn-secondary" autoFocus aria-disabled={busy}
              onClick={() => { if (!busy) dialog.current?.close(); }}>Cancel</button>
            <button type="button" className="btn btn-danger" aria-disabled={busy} onClick={confirmDelete}>Delete permanently</button>
          </div>
          <p role="status" className={styles.hint}>{pending === 'delete' ? 'Deleting…' : ''}</p>
          {deleteError ? <p role="alert" className="banner error">{deleteError}</p> : null}
        </div>
      </dialog>
    </article>
  );
}
