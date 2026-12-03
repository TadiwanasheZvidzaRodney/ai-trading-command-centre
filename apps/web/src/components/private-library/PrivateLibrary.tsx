'use client';

import { useEffect, useRef, useState } from 'react';
import { PrivateAccess } from './PrivateAccess';
import { PrivateDocument } from './PrivateDocument';
import { PrivateOutcome } from './PrivateOutcome';
import { PrivateSearch } from './PrivateSearch';
import { PrivateUpload } from './PrivateUpload';
import { PrivateVersions } from './PrivateVersions';
import { isPrivateAuthError, privateErrorMessage, type DocumentPage, type KnowledgeDocument, type PrivateApi, type ReviewUpdate } from './private-api';
import { findDocuments } from './private-workflow';
import styles from './private-library.module.css';

export function PrivateLibrary() {
  return <PrivateAccess>{(api, onUnauthorized) => <Library api={api} onUnauthorized={onUnauthorized} />}</PrivateAccess>;
}

type Collection = { kind: 'loading' } | { kind: 'error'; message: string } | ({ kind: 'ready' } & DocumentPage);
type Paging = { kind: 'idle' | 'loading' | 'success' } | { kind: 'error'; message: string };

function Library({ api, onUnauthorized }: { api: PrivateApi; onUnauthorized: () => void }) {
  const [collection, setCollection] = useState<Collection>({ kind: 'loading' });
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [paging, setPaging] = useState<Paging>({ kind: 'idle' });
  const [mutationCount, setMutationCount] = useState(0);
  const [removal, setRemoval] = useState<{ count: number; message: string }>();
  const heading = useRef<HTMLHeadingElement>(null);
  const lifetime = useRef<AbortController | null>(null);
  const requestedCursors = useRef(new Set<string>());
  const deletedIds = useRef(new Set<string>());
  const pagingInFlight = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    async function load() {
      try {
        const page = await api.list(controller.signal);
        if (!controller.signal.aborted) setCollection({ kind: 'ready', ...page });
      } catch (error) {
        if (controller.signal.aborted) return;
        if (isPrivateAuthError(error)) onUnauthorized();
        else setCollection({ kind: 'error', message: privateErrorMessage(error, 'Could not load private documents.') });
      }
    }
    void load();
    return () => controller.abort();
  }, [api, loadAttempt, onUnauthorized]);

  useEffect(() => {
    if (removal) heading.current?.focus();
  }, [removal]);

  function store(doc: KnowledgeDocument) {
    setCollection((current) => {
      if (current.kind !== 'ready') return current;
      const exists = current.documents.some(({ id }) => id === doc.id);
      const documents = exists ? current.documents.map((item) => item.id === doc.id ? doc : item)
        : [doc, ...current.documents];
      return { ...current, documents };
    });
  }

  function batchChange(active: boolean) {
    setMutationCount((count) => count + (active ? 1 : -1));
  }

  async function mutate<T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted) return;
    batchChange(true);
    try {
      const result = await fn(signal);
      if (!signal.aborted) return result;
    } catch (error) {
      if (signal.aborted) return;
      if (isPrivateAuthError(error)) onUnauthorized();
      else throw error;
    } finally {
      if (!signal.aborted) batchChange(false);
    }
  }

  async function update(id: string, change: ReviewUpdate) {
    return mutate(async (signal) => {
      const updated = await api.update(id, change, signal);
      if (!signal.aborted) store(updated);
      return updated;
    });
  }

  async function remove(id: string) {
    await mutate(async (signal) => {
      await api.remove(id, signal);
      if (signal.aborted) return;
      removeFromList(id, 'Private document deleted.');
    });
  }

  function removeFromList(id: string, message: string) {
    deletedIds.current.add(id);
    setCollection((current) => current.kind === 'ready'
      ? { ...current, documents: current.documents.filter((doc) => doc.id !== id) } : current);
    setRemoval((current) => ({ count: (current?.count ?? 0) + 1, message }));
  }

  async function reload(id: string) {
    return mutate(async (signal) => {
      const [latest] = await findDocuments(api, [id], signal);
      if (signal.aborted) return;
      if (latest) store(latest);
      else removeFromList(id, 'This document is no longer in the private library.');
      return latest;
    });
  }

  async function loadMore() {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || pagingInFlight.current || collection.kind !== 'ready' || collection.nextCursor === null) return;
    const cursor = collection.nextCursor;
    pagingInFlight.current = true;
    setPaging({ kind: 'loading' });
    try {
      const page = await api.list(signal, cursor);
      if (signal.aborted) return;
      if (page.nextCursor === cursor || (page.nextCursor && requestedCursors.current.has(page.nextCursor))) {
        setPaging({ kind: 'error', message: 'The private listener returned a repeated cursor. Reload the page to start again.' });
        return;
      }
      requestedCursors.current.add(cursor);
      const incoming = page.documents.filter(({ id }) => !deletedIds.current.has(id));
      setCollection((current) => {
        if (current.kind !== 'ready') return current;
        const known = new Set(current.documents.map(({ id }) => id));
        const additional = incoming.filter(({ id }) => !known.has(id) && known.add(id));
        return { ...current, documents: [...current.documents, ...additional], nextCursor: page.nextCursor };
      });
      setPaging({ kind: 'success' });
    } catch (error) {
      if (signal.aborted) return;
      if (isPrivateAuthError(error)) onUnauthorized();
      else setPaging({ kind: 'error', message: privateErrorMessage(error, 'Could not load more documents. Try again.') });
    } finally {
      pagingInFlight.current = false;
    }
  }

  if (collection.kind === 'loading') return <p role="status">Loading private documents…</p>;
  if (collection.kind === 'error') {
    return <div className="stack">
      <p className="banner error" role="alert">{collection.message}</p>
      <div><button type="button" className="btn btn-secondary" onClick={() => {
        setCollection({ kind: 'loading' });
        setLoadAttempt((attempt) => attempt + 1);
      }}>Retry loading documents</button></div>
    </div>;
  }

  return <>
    <PrivateUpload api={api} onUnauthorized={onUnauthorized} onUploaded={store} onBatchChange={batchChange} />
    {mutationCount > 0 ? <p role="status">Local search is paused while the library updates.</p>
      : <PrivateSearch api={api} onUnauthorized={onUnauthorized} />}
    <section className={`card ${styles.panel}`} aria-labelledby="private-documents">
      <div className="card-header"><h3 ref={heading} tabIndex={-1} className="card-title" id="private-documents">Private documents</h3></div>
      <div className="card-body stack">
        <p role="status" className={styles.hint}>{removal?.message}</p>
        {collection.documents.length ? collection.documents.map((doc) => (
          <PrivateDocument key={doc.id} doc={doc} update={update} remove={remove} reload={reload}>
            <PrivateVersions key={doc.revision} documentId={doc.id} api={api} onUnauthorized={onUnauthorized} />
          </PrivateDocument>
        )) : <p>{collection.nextCursor ? 'No documents on this page. Load more to continue.' : 'No private documents yet. Upload a file to begin.'}</p>}
        {collection.nextCursor !== null || paging.kind === 'success' ? (
          <div className="stack">
            <p role="status">
              {paging.kind === 'loading' ? 'Loading more private documents…'
                : `${collection.documents.length} loaded${collection.nextCursor === null ? ' · End of library' : ''}.`}
            </p>
            <div><button type="button" className="btn btn-secondary"
              aria-disabled={paging.kind === 'loading' || collection.nextCursor === null} onClick={loadMore}>
              Load more documents
            </button></div>
          </div>
        ) : null}
        {paging.kind === 'error' ? <p role="alert" className="banner error">{paging.message}</p> : null}
      </div>
    </section>
    <PrivateOutcome api={api} onUnauthorized={onUnauthorized} onSaved={store} onSavingChange={batchChange} />
  </>;
}
