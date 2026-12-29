'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

const path = '/api/v1/hybrid/summaries';
type Summary = {
  schema: 'ATC-RESEARCH-SUMMARY/1';
  datasetId: string;
  symbol: string;
  ticks: number;
  chunks: number;
  firstTickMs: number;
  lastTickMs: number;
  reportSha256: string;
  qualification: 'unverified';
};
// Reject unexpected keys locally before any network request. Server repeats validation.
function parseSummary(value: unknown): Summary {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid summary.');
  const s = value as Partial<Summary>;
  const keys = ['schema', 'datasetId', 'symbol', 'ticks', 'chunks', 'firstTickMs', 'lastTickMs', 'reportSha256', 'qualification'];
  if (Object.keys(value).length !== keys.length || keys.some((key) => !Object.hasOwn(value, key)) ||
      s.schema !== 'ATC-RESEARCH-SUMMARY/1' || s.qualification !== 'unverified' ||
      typeof s.datasetId !== 'string' || !/^[a-f0-9]{64}$/.test(s.datasetId) ||
      typeof s.reportSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(s.reportSha256) ||
      typeof s.symbol !== 'string' || !/^[A-Za-z0-9_.-]{1,32}$/.test(s.symbol) ||
      ![s.ticks, s.chunks, s.firstTickMs, s.lastTickMs].every((v) => typeof v === 'number' && Number.isSafeInteger(v) && v > 0))
    throw new Error('Only an ATC research summary can be uploaded.');
  return s as Summary;
}
type Receipt = { schema: 'ATC-RESEARCH-RECEIPT/1'; summary: Summary };

export function ResearchSummaries() {
  const [summaries, setSummaries] = useState<Summary[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [consent, setConsent] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    api.get<{ summaries: Summary[] }>(path, controller.signal)
      .then((r) => setSummaries(r.summaries))
      .catch(() => {
        if (!controller.signal.aborted) setError('Research summary service unavailable.');
      });
    return () => controller.abort();
  }, []);
  async function upload() {
    if (!file || !consent || busy) return;
    setBusy(true);
    setError('');
    setReceipt(null);
    try {
      if (file.size > 2048) throw new Error('Select the small summary JSON, not an archive.');
      const body = parseSummary(JSON.parse(await file.text()));
      const r = await api.post<Receipt>(path, body);
      setReceipt(r);
      setSummaries((previous) => [
        ...previous.filter((x) => x.datasetId !== r.summary.datasetId),
        r.summary,
      ]);
      setConsent(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Upload unavailable. Keep the queued summary and retry.');
    } finally {
      setBusy(false);
    }
  }
  function download() {
    if (!receipt) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(receipt)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `atc-receipt-${receipt.summary.datasetId}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <section className="card">
      <div className="card-header"><h3 className="card-title">Local research summaries</h3></div>
      <div className="card-body stack small">
        <p className="muted">Only archive counts, time bounds and fingerprints are shared. Raw ticks and research runs stay on your computer. Imported records are unverified research, not execution authorization.</p>
        <label>
          Summary JSON
          <input type="file" accept=".json,application/json" disabled={busy} onChange={(e) => {
            setFile(e.target.files?.[0] ?? null);
            setReceipt(null);
            setConsent(false);
          }} />
        </label>
        <label><input type="checkbox" checked={consent} disabled={busy} onChange={(e) => setConsent(e.target.checked)} /> Share this summary with this signed-in account</label>
        <button className="btn" disabled={!file || !consent || busy} onClick={() => void upload()}>
          {busy ? 'Uploading…' : 'Upload summary'}
        </button>
        {error && <p role="alert" className="banner error">{error}</p>}
        {receipt && <div role="status">
          Summary acknowledged. Download the receipt to mark the local outbox item complete.
          <button className="btn" onClick={download}>Download receipt</button>
        </div>}
        <div className="table-wrap">
          <table>
            <thead><tr><th>Instrument</th><th>Ticks</th><th>Chunks</th><th>Last tick (UTC)</th></tr></thead>
            <tbody>
              {summaries.map((s) => <tr key={s.datasetId}>
                <td>{s.symbol}<div className="mono muted">{s.datasetId.slice(0, 12)}</div></td>
                <td>{s.ticks.toLocaleString()}</td><td>{s.chunks}</td>
                <td>{new Date(s.lastTickMs).toISOString().slice(0, 16).replace('T', ' ')}</td>
              </tr>)}
              {!summaries.length && <tr><td colSpan={4}>No imported summaries.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
