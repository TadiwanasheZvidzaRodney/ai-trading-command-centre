'use client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Copy, KeyRound, X } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { devicesPath, type Device } from '../../lib/mt5';
import styles from './connections.module.css';

export type Action = { kind: 'pair' } | { kind: 'rotate' | 'revoke'; device: Device };

export function DeviceDialog({
  action,
  close,
  refresh,
}: {
  action: Action;
  close: () => void;
  refresh: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [secret, setSecret] = useState('');
  const [visible, setVisible] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const title = {
    pair: 'Pair a demo terminal',
    rotate: 'Rotate credential',
    revoke: 'Revoke device',
  }[action.kind];
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    window.addEventListener('pagehide', close);
    return () => {
      window.removeEventListener('pagehide', close);
      element.close();
    };
  }, [close]);
  useEffect(() => {
    if (!secret) return;
    const timer = window.setTimeout(close, 120000);
    return () => window.clearTimeout(timer);
  }, [secret, close]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (locked.current) return;
    const fields = new FormData(e.currentTarget);
    const pairing = action.kind === 'pair';
    const path =
      action.kind === 'pair'
        ? devicesPath
        : devicesPath + '/' + encodeURIComponent(action.device.id) + '/' + action.kind;
    const payload = pairing
      ? { name: String(fields.get('name')).trim(), symbol: String(fields.get('symbol')).trim() }
      : undefined;
    if (payload && !payload.name) {
      setError('Give the terminal a name.');
      return;
    }
    locked.current = true;
    setBusy(true);
    setError('');
    try {
      const response = await api.post<{ credential?: string }>(path, payload);
      refresh();
      if (action.kind === 'revoke') {
        close();
        return;
      }
      if (!response.credential) throw new Error();
      setSecret(response.credential);
    } catch (err) {
      if (err instanceof ApiError && err.status === 400) {
        setError('Check the device name and broker symbol.');
        locked.current = false;
      } else {
        setUncertain(true);
        setError(
          'Could not confirm the change. Check the list before retrying. If a credential was lost, rotate it.',
        );
        refresh();
      }
    } finally {
      setBusy(false);
    }
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
      setError('');
    } catch {
      setVisible(true);
      setError('Clipboard unavailable. Select and copy the credential manually.');
    }
  }
  return (
    <dialog
      ref={dialog}
      aria-labelledby="device-heading"
      className={styles.modal}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <div className={styles.row}>
        <h2 id="device-heading">{secret ? 'Save your credential' : title}</h2>
        <button
          type="button"
          className="btn btn-ghost"
          onClick={close}
          disabled={busy}
          aria-label="Close"
        >
          <X size={18} />
        </button>
      </div>
      {secret ? (
        <div className={styles.stack}>
          <p>
            Save this credential now. It disappears when you close this window or after two minutes.
          </p>
          <div className={styles.code}>{visible ? secret : '••••••••••••••••••••'}</div>
          <div className={styles.actions}>
            <button className="btn" onClick={() => setVisible(!visible)}>
              {visible ? 'Hide' : 'Reveal'}
            </button>
            <button className="btn btn-primary" onClick={copy}>
              <Copy size={16} />
              {copied ? 'Copied' : 'Copy credential'}
            </button>
          </div>
          <p>
            In MT5, put your verified HTTPS API origin on line 1 of{' '}
            <code>MQL5/Files/ATC-Observer.cfg</code> and this credential on line 2. Allow that
            origin in WebRequest settings, then enable <code>EnableUpload</code> on the Observer.
          </p>
          <button className="btn" onClick={close}>
            Done
          </button>
        </div>
      ) : (
        <form className={styles.stack} onSubmit={submit}>
          {action.kind === 'pair' ? (
            <>
              <label>
                Device name
                <input
                  autoComplete="off"
                  required
                  name="name"
                  placeholder="Gold demo"
                  maxLength={64}
                />
              </label>
              <label>
                Broker symbol
                <input
                  required
                  name="symbol"
                  autoCapitalize="off"
                  spellCheck={false}
                  pattern={'[A-Za-z0-9._#\\-]+'}
                  defaultValue="XAUUSD"
                  maxLength={64}
                />
              </label>
              <p>
                Match the exact symbol in Market Watch, including any suffix such as XAUUSD.a. Only
                demo gold observations are supported.
              </p>
            </>
          ) : (
            <p>
              <strong>{action.device.name}</strong> · {action.device.symbol} · …
              {action.device.id.slice(-6)}
              <br />
              {action.kind === 'rotate'
                ? 'This immediately invalidates the current credential and clears the last quote. Update the terminal file and restart the Observer.'
                : 'This permanently stops uploads and clears the last quote. You will need to pair this device again.'}
            </p>
          )}
          <div className={styles.actions}>
            <button type="button" className="btn" disabled={busy} onClick={close}>
              Cancel
            </button>
            <button
              type="submit"
              className={action.kind === 'revoke' ? 'btn btn-danger' : 'btn btn-primary'}
              disabled={busy || uncertain}
            >
              <KeyRound size={15} />
              {busy ? 'Saving…' : action.kind === 'pair' ? 'Create credential' : title}
            </button>
          </div>
        </form>
      )}
      {error && (
        <p role="alert" className="negative">
          {error}
        </p>
      )}
    </dialog>
  );
}
