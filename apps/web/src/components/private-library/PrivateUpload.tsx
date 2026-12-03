import { useId, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { isPrivateAuthError, privateErrorMessage, type KnowledgeDocument, type PrivateApi } from './private-api';
import { FILE_ACCEPT, MAX_FILES, uploadBatch, type UploadProgress } from './private-workflow';
import { usePrivateTask } from './usePrivateTask';
import styles from './private-library.module.css';

type Entry = { filename: string; progress?: UploadProgress };

export function PrivateUpload({
  api, onUnauthorized, onUploaded, onBatchChange,
}: {
  api: PrivateApi;
  onUnauthorized: () => void;
  onUploaded: (doc: KnowledgeDocument) => void;
  onBatchChange: (active: boolean) => void;
}) {
  const id = useId();
  const picker = useRef<HTMLInputElement>(null);
  const start = usePrivateTask();
  const [files, setFiles] = useState<File[]>([]);
  const [consent, setConsent] = useState(false);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [active, setActive] = useState(false);
  const [error, setError] = useState('');
  const uploaded = entries.filter((entry) => entry.progress?.status === 'uploaded').length;
  const failed = entries.filter((entry) => entry.progress?.status === 'failed').length;

  function select(event: ChangeEvent<HTMLInputElement>) {
    const selection = event.target.files;
    setEntries([]);
    setConsent(false);
    if (selection && selection.length > MAX_FILES) {
      event.target.value = '';
      setFiles([]);
      setError(`Select at most ${MAX_FILES} files at a time.`);
    } else {
      setFiles(Array.from(selection ?? []));
      setError('');
    }
  }

  async function upload(event: FormEvent) {
    event.preventDefault();
    if (!files.length || !consent) return;
    const task = start();
    if (!task) return;
    setError('');
    setActive(true);
    onBatchChange(true);
    setEntries(files.map((file) => ({ filename: file.name })));
    try {
      await uploadBatch(files, consent, api.upload, (progress) => {
        setEntries((current) => current.map((entry, index) => index === progress.index ? { ...entry, progress } : entry));
        if (progress.status === 'uploaded') onUploaded(progress.document);
      }, task.signal);
    } catch (cause) {
      if (task.signal.aborted) return;
      if (isPrivateAuthError(cause)) onUnauthorized();
      else setError(privateErrorMessage(cause, 'The upload batch could not finish.'));
    } finally {
      task.finish();
      if (!task.signal.aborted) {
        setActive(false);
        onBatchChange(false);
        setFiles([]);
        setConsent(false);
        if (picker.current) picker.current.value = '';
      }
    }
  }

  return (
    <section className={`card ${styles.panel}`} aria-labelledby={`${id}-title`}>
      <div className="card-header"><h3 className="card-title" id={`${id}-title`}>Add research files</h3></div>
      <form className="card-body stack" onSubmit={upload}>
        <label className="field" htmlFor={`${id}-files`}>
          <span className="label">Choose private files</span>
          <input ref={picker} id={`${id}-files`} type="file" className="input" accept={FILE_ACCEPT} multiple
            disabled={active} onChange={select} aria-describedby={`${id}-limits`} />
        </label>
        <p id={`${id}-limits`} className={styles.hint}>
          Plain text, CSV, PDF, PNG or JPEG. Up to 20 files per selection, 10 MiB each. Filenames must be at most 120 characters.
        </p>
        <label className={styles.checkbox}>
          <input type="checkbox" checked={consent} disabled={active} onChange={(event) => setConsent(event.target.checked)} />
          I have the rights to use these files and consent to local upload and text extraction.
        </label>
        <div><button type="submit" className="btn btn-primary" aria-disabled={!files.length || !consent || active}>Upload locally</button></div>
        <p className={styles.hint} role="status">
          {active ? `Upload in progress: ${uploaded + failed} of ${entries.length} files processed.`
            : entries.length ? `${uploaded} uploaded, ${failed} failed.` : files.length ? `${files.length} selected.` : ''}
        </p>
        {error ? <p className="banner error" role="alert">{error}</p> : null}
        {entries.length ? (
          <ul className={styles.uploadList} aria-label="File upload outcomes">
            {entries.map(({ filename, progress }, index) => (
              <li key={index}><strong>{filename}</strong> — {progress?.status === 'failed' ? progress.message
                : progress?.status === 'uploaded' ? 'Uploaded' : progress?.status === 'uploading' ? 'Uploading…' : 'Waiting'}</li>
            ))}
          </ul>
        ) : null}
        {!active && failed ? <p>Check the document list before retrying. Select only the files you still need to upload.</p> : null}
      </form>
    </section>
  );
}
