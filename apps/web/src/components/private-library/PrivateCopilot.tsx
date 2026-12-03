'use client';

import { useId, useState } from 'react';
import Link from 'next/link';
import { PrivateAccess } from './PrivateAccess';
import { PrivateSearch } from './PrivateSearch';
import styles from './private-library.module.css';

export function PrivateCopilot({ instrument }: { instrument: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <section className={`card ${styles.panel}`} aria-labelledby={`${id}-title`}>
      <div className="card-header"><h3 className="card-title" id={`${id}-title`}>Private research</h3></div>
      <div className="card-body stack">
        <p>Look up your own reviewed research independently of AI analysis. Nothing in this panel is added to Copilot requests or history.</p>
        <div className={styles.actions}>
          <Link className="btn btn-secondary" href="/knowledge">Open private research library</Link>
          <button type="button" className="btn btn-ghost" aria-expanded={open} aria-controls={`${id}-content`}
            onClick={() => setOpen((value) => !value)}>{open ? 'Hide local search' : 'Show local search'}</button>
        </div>
        <div id={`${id}-content`} hidden={!open}>
          {open ? <PrivateAccess>{(api, onUnauthorized) => (
            <PrivateSearch key={instrument} api={api} onUnauthorized={onUnauthorized} instrument={instrument} />
          )}</PrivateAccess> : null}
        </div>
      </div>
    </section>
  );
}
