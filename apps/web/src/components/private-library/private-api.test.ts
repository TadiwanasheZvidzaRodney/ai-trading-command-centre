import { describe, expect, it, vi } from 'vitest';
import { createPrivateApi, isRevisionConflict, privateErrorMessage, privateOrigin } from './private-api';

const config = { configured: true, port: 4401 };
const origin = 'http://localhost:4401';
const document = {
  id: 'local/id ?#', filename: 'fixture.txt', mimeType: 'text/plain',
  status: 'needs_review', extractedText: 'fixture draft', reviewedText: null,
  included: false, createdAt: '2026-01-01', updatedAt: '2026-01-01', revision: 3,
};
const json = (body: unknown, status = 200) => Response.json(body, { status });
const setup = (cookie = () => 'other=abc; atc_csrf=fixture%2Dtoken') => {
  const fetcher = vi.fn<typeof fetch>();
  return { fetcher, api: createPrivateApi(origin, fetcher, cookie) };
};

describe('private listener adapter', () => {
  it('only accepts configured localhost on a valid, distinct port', () => {
    expect(privateOrigin('localhost', config)).toBe(origin);
    for (const host of ['127.0.0.1', '[::1]', 'localhost.example', 'example.com', '']) {
      expect(privateOrigin(host, config)).toBeNull();
    }
    for (const port of [null, 0, -1, 1.5, 65536, '4401' as unknown as number]) {
      expect(privateOrigin('localhost', { configured: true, port })).toBeNull();
    }
    expect(privateOrigin('localhost', { ...config, configured: false })).toBeNull();
    expect(privateOrigin('localhost', config, [origin])).toBeNull();
    expect(() => createPrivateApi('https://remote.test', vi.fn(), () => '')).toThrow();
  });

  it('uses the literal local origin and never follows redirects or caches responses', async () => {
    const { api, fetcher } = setup();
    const page = { documents: [document], nextCursor: 'local/& opaque' };
    fetcher.mockResolvedValueOnce(json(page));
    await expect(api.list()).resolves.toEqual(page);
    expect(fetcher).toHaveBeenCalledWith(`${origin}/api/v1/knowledge/documents`, expect.objectContaining({
      method: 'GET', credentials: 'include', cache: 'no-store', redirect: 'error',
      referrerPolicy: 'no-referrer', headers: { accept: 'application/json' },
    }));
    fetcher.mockResolvedValueOnce(json({ documents: [], nextCursor: null }));
    await api.list(undefined, page.nextCursor);
    expect(fetcher).toHaveBeenLastCalledWith(`${origin}/api/v1/knowledge/documents?cursor=local%2F%26%20opaque`, expect.objectContaining({ method: 'GET' }));
  });

  it('fetches prior reviews on demand from the encoded private document path', async () => {
    const { api, fetcher } = setup();
    const versions = [{ revision: 1, text: '<em>Stored plain text</em>', included: false, updatedAt: '2026-01-01' }];
    fetcher.mockResolvedValueOnce(json({ versions }));
    const signal = new AbortController().signal;
    expect(fetcher).not.toHaveBeenCalled();

    await expect(api.versions(document.id, signal)).resolves.toEqual(versions);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledWith(
      `${origin}/api/v1/knowledge/documents/${encodeURIComponent(document.id)}/versions`,
      expect.objectContaining({ method: 'GET', signal, cache: 'no-store', credentials: 'include', headers: { accept: 'application/json' } }),
    );
  });

  it('sends one binary file plus encoded metadata and current cookie token', async () => {
    const cookie = vi.fn<() => string>().mockReturnValue('atc_csrf=third')
      .mockReturnValueOnce('atc_csrf=first').mockReturnValueOnce('atc_csrf=second');
    const { api, fetcher } = setup(cookie);
    fetcher.mockImplementation(async () => json({ document }));
    const file = new File(['abc'], 'résumé #.txt', { type: 'text/plain' });
    await expect(api.upload(file, 'text/plain')).resolves.toEqual(document);
    expect(fetcher).toHaveBeenNthCalledWith(1, `${origin}/api/v1/knowledge/documents`, expect.objectContaining({
      method: 'POST', body: file,
      headers: {
        accept: 'application/json', 'content-type': 'application/octet-stream',
        'x-csrf-token': 'first', 'x-knowledge-name': encodeURIComponent(file.name),
        'x-knowledge-type': 'text/plain', 'x-knowledge-consent': 'accepted',
      },
    }));
    const review = { reviewedText: 'edited', reviewed: true, included: false, expectedRevision: 3 };
    await api.update(document.id, review);
    expect(fetcher).toHaveBeenNthCalledWith(2, `${origin}/api/v1/knowledge/documents/local%2Fid%20%3F%23`, expect.objectContaining({
      method: 'PATCH', body: JSON.stringify(review),
      headers: expect.objectContaining({ 'x-csrf-token': 'second', 'content-type': 'application/json' }),
    }));
    fetcher.mockResolvedValueOnce(json({ ok: true }));
    await api.remove(document.id);
    expect(fetcher).toHaveBeenLastCalledWith(`${origin}/api/v1/knowledge/documents/${encodeURIComponent(document.id)}`, expect.objectContaining({
      method: 'DELETE', headers: expect.objectContaining({ 'x-csrf-token': 'third' }),
    }));
  });

  it('distinguishes a revision conflict and never retries a PATCH automatically', async () => {
    const { api, fetcher } = setup();
    fetcher.mockResolvedValueOnce(json({ error: { code: 'CONFLICT' } }, 409));
    await expect(api.update(document.id, {
      reviewedText: 'stale text', reviewed: true, included: true, expectedRevision: 3,
    })).rejects.toMatchObject({ kind: 'conflict' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['VERSION_HISTORY_LIMIT', 'versionHistoryLimit', /review history limit.*no changes were saved/i],
    ['BUSY', 'busy', /private storage is busy.*try again/i],
  ])('does not make the editor reload for PATCH 409 %s', async (code, kind, guidance) => {
    const { api, fetcher } = setup();
    fetcher.mockResolvedValueOnce(json({ error: { code, message: 'do not expose backend details' } }, 409));

    await expect(api.update(document.id, {
      reviewedText: 'synthetic review', reviewed: true, included: false, expectedRevision: 3,
    })).rejects.toSatisfy((error: unknown) => {
      expect(error).toMatchObject({ kind });
      expect(isRevisionConflict(error)).toBe(false);
      expect(privateErrorMessage(error, '')).toMatch(guidance);
      expect(privateErrorMessage(error, '')).not.toContain('do not expose backend details');
      return true;
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('distinguishes a busy private read from a generic rejection', async () => {
    const { api, fetcher } = setup();
    fetcher.mockResolvedValueOnce(json({ error: { code: 'BUSY' } }, 409));
    await expect(api.versions(document.id)).rejects.toMatchObject({ kind: 'busy' });
  });

  it('fails closed without a readable CSRF cookie or on dot-segment IDs', async () => {
    const { api, fetcher } = setup(() => 'atc_csrf=%malformed');
    await expect(api.search('fixture')).rejects.toMatchObject({ kind: 'csrf' });
    await expect(api.remove('..')).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('returns the saved outcome document so the library can show it without reloading', async () => {
    const { api, fetcher } = setup();
    const saved = { ...document, status: 'reviewed', reviewedText: 'Fixture judgement', included: true };
    fetcher.mockResolvedValueOnce(json({ document: saved }, 201));
    const outcome = {
      scenarioId: 'private-scenario', outcome: 'invalidated' as const,
      note: 'Fixture judgement', acknowledged: true as const,
    };
    await expect(api.recordOutcome(outcome)).resolves.toEqual(saved);
    expect(fetcher).toHaveBeenCalledWith(`${origin}/api/v1/knowledge/outcomes`, expect.objectContaining({
      method: 'POST', body: JSON.stringify(outcome),
      headers: expect.objectContaining({ 'x-csrf-token': 'fixture-token' }),
    }));
  });

  it('explains an unknown saved report on outcome submission without echoing private input', async () => {
    const { api, fetcher } = setup();
    const scenarioId = 'private-scenario-do-not-echo';
    const note = 'private note do not echo';
    fetcher.mockResolvedValueOnce(json({ error: { code: 'NOT_FOUND', message: `${scenarioId}: ${note}` } }, 404));

    await expect(api.recordOutcome({ scenarioId, outcome: 'confirmed', note, acknowledged: true }))
      .rejects.toMatchObject({ kind: 'scenarioNotFound', message: 'Saved report not found; check the scenario ID.' });

    fetcher.mockResolvedValueOnce(json({ error: { code: 'NOT_FOUND' } }, 404));
    await expect(api.remove(document.id)).rejects.toMatchObject({ kind: 'rejected' });
  });

  it.each([
    ['TOOL_UNAVAILABLE', 'toolUnavailable', /pdftotext.*Tesseract.*plain text/i],
    ['SANDBOX_UNAVAILABLE', 'sandboxUnavailable', /Bubblewrap.*Linux user namespace.*plain text/i],
    ['RESOURCE_LIMIT_UNAVAILABLE', 'resourceLimitUnavailable', /resource limiter.*prlimit.*installed and executable.*plain text/i],
    ['AGGREGATE_LIMIT_UNAVAILABLE', 'aggregateLimitUnavailable', /PDF.*image.*temporarily unavailable.*plain text/i],
  ])('shows distinct setup guidance for %s without exposing diagnostics', async (code, kind, guidance) => {
    const { api, fetcher } = setup();
    const diagnostic = '/private/path/never-show-this.pdf';
    fetcher.mockResolvedValueOnce(json({ error: { code, message: diagnostic } }, 503));

    await expect(api.upload(new File(['fixture'], 'fixture.pdf'), 'application/pdf')).rejects.toSatisfy((error: unknown) => {
      expect(error).toMatchObject({ kind });
      const displayed = privateErrorMessage(error, 'Could not upload this file.');
      expect(displayed).toMatch(guidance);
      expect(displayed).not.toContain(diagnostic);
      return true;
    });
  });

  it('distinguishes an unavailable local authentication store without exposing diagnostics', async () => {
    const { api, fetcher } = setup();
    const diagnostic = 'do not expose the synthetic store failure';
    fetcher.mockResolvedValueOnce(json({ error: { code: 'SESSION_UNAVAILABLE', message: diagnostic } }, 503));

    await expect(api.list()).rejects.toSatisfy((error: unknown) => {
      expect(error).toMatchObject({ kind: 'sessionUnavailable' });
      const displayed = privateErrorMessage(error, 'Could not load private documents.');
      expect(displayed).toMatch(/local authentication store.*retry/i);
      expect(displayed).not.toContain(diagnostic);
      return true;
    });
  });

  it('posts the query only in JSON and redacts raw error messages', async () => {
    const { api, fetcher } = setup();
    const citations = [{ id: 'fixture', filename: 'fixture.txt', excerpt: 'fixture', version: 1 }];
    fetcher.mockResolvedValueOnce(json({ results: citations }));
    await expect(api.search('fixture & research')).resolves.toEqual(citations);
    expect(fetcher).toHaveBeenCalledWith(`${origin}/api/v1/knowledge/search`, expect.objectContaining({
      method: 'POST', body: '{"query":"fixture & research"}',
      headers: expect.objectContaining({ 'x-csrf-token': 'fixture-token' }),
    }));
    fetcher.mockResolvedValueOnce(json({ error: { code: 'EXTRACTION_FAILED', message: 'do not surface' } }, 422));
    await expect(api.upload(new File(['x'], 'x.txt'), '.txt')).rejects.toMatchObject({ kind: 'extraction' });
    fetcher.mockResolvedValueOnce(json({ results: [{ excerpt: 'invalid' }] }));
    await expect(api.search('fixture')).rejects.toMatchObject({ kind: 'invalid' });
  });
});
