import { z } from 'zod';

type PrivateConfig = { configured: boolean; port: number | null };

export function privateOrigin(
  hostname: string,
  config: PrivateConfig | undefined,
  blockedOrigins: readonly string[] = [],
): string | null {
  const port = config?.port;
  if (
    hostname !== 'localhost' || config?.configured !== true ||
    typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535
  ) return null;

  const origin = `http://localhost:${port}`;
  return blockedOrigins.includes(new URL(origin).origin) ? null : origin;
}

const knowledgeDocument = z.object({
  id: z.string().min(1),
  filename: z.string(),
  mimeType: z.string(),
  status: z.enum(['needs_review', 'reviewed']),
  extractedText: z.string(),
  reviewedText: z.string().nullable(),
  included: z.boolean(),
  revision: z.number().int().nonnegative(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
const citation = z.object({
  id: z.string().min(1), filename: z.string(), excerpt: z.string(), version: z.number().int(),
});
const reviewVersion = z.object({
  revision: z.number().int().nonnegative(), text: z.string(), included: z.boolean(), updatedAt: z.string(),
});
const documentList = z.object({ documents: z.array(knowledgeDocument), nextCursor: z.string().min(1).nullable() });
const documentResponse = z.object({ document: knowledgeDocument });
const searchResponse = z.object({ results: z.array(citation) });
const versionsResponse = z.object({ versions: z.array(reviewVersion) });
const deleteResponse = z.object({ ok: z.literal(true) });
const errorResponse = z.object({ error: z.object({ code: z.string() }) });

export type KnowledgeDocument = z.infer<typeof knowledgeDocument>;
export type DocumentPage = z.infer<typeof documentList>;
export type Citation = z.infer<typeof citation>;
export type ReviewVersion = z.infer<typeof reviewVersion>;
export type ReviewUpdate = { reviewedText: string; reviewed: boolean; included: boolean; expectedRevision: number };
export type ReviewedOutcome = {
  scenarioId: string; outcome: 'confirmed' | 'invalidated'; note: string; acknowledged: true;
};
export type PrivateApi = ReturnType<typeof createPrivateApi>;

const messages = {
  auth: 'Your private session is no longer authorized. Sign in again to continue.',
  sessionUnavailable: 'The local authentication store is unavailable. Check that the local session service is running, then retry.',
  scenarioNotFound: 'Saved report not found; check the scenario ID.',
  conflict: 'This document changed elsewhere. Reload the latest version before making changes.',
  versionHistoryLimit: 'This document has reached the local review history limit. No changes were saved. You can still view its saved revisions.',
  busy: 'Private storage is busy. Wait a moment, then try again.',
  csrf: 'The security token is missing or expired. Refresh the page or sign in again.',
  connection: 'The private listener could not be reached. Check the local setup and try again.',
  invalid: 'The private listener returned an unexpected response.',
  toolUnavailable: 'A required local extraction tool is unavailable. Check that pdftotext (PDF) or Tesseract (images) is installed and executable on the listener host, or upload a plain text version.',
  sandboxUnavailable: 'The local extraction sandbox is unavailable. Ask the local administrator to check Bubblewrap and Linux user namespace support, or upload a plain text version.',
  resourceLimitUnavailable: 'The local extraction resource limiter is unavailable. Check that prlimit is installed and executable on the listener host, or upload a plain text version.',
  aggregateLimitUnavailable: 'PDF and image extraction is temporarily unavailable until aggregate resource protection is verified. Upload a plain text or CSV version instead.',
  extraction: 'Text extraction failed. Try another copy or upload a plain text version.',
  empty: 'No text could be extracted. Try a readable copy or a plain text version.',
  tooLarge: 'The private listener rejected the file size.',
  rejected: 'The private listener rejected this request.',
};

class PrivateApiError extends Error {
  constructor(readonly kind: keyof typeof messages) {
    super(messages[kind]);
  }
}

export function privateErrorMessage(error: unknown, fallback: string) {
  return error instanceof PrivateApiError ? error.message : fallback;
}

export function isPrivateAuthError(error: unknown) {
  return error instanceof PrivateApiError && error.kind === 'auth';
}

export function isRevisionConflict(error: unknown) {
  return error instanceof PrivateApiError && error.kind === 'conflict';
}

function csrfToken(cookie: string) {
  const match = cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith('atc_csrf='));
  try {
    const token = decodeURIComponent(match?.slice('atc_csrf='.length) ?? '');
    return /^[\x21-\x7e]+$/.test(token) ? token : null;
  } catch {
    return null;
  }
}

const documents = '/api/v1/knowledge/documents';
const outcomes = '/api/v1/knowledge/outcomes';

function documentPath(id: string) {
  if (!id || id === '.' || id === '..') throw new PrivateApiError('invalid');
  return `${documents}/${encodeURIComponent(id)}`;
}

export function createPrivateApi(
  origin: string,
  fetcher: typeof fetch = (input, init) => fetch(input, init),
  readCookie = () => document.cookie,
) {
  const port = /^http:\/\/localhost:(\d{1,5})$/.exec(origin)?.[1];
  if (!port || privateOrigin('localhost', { configured: true, port: Number(port) }) !== origin) {
    throw new Error('Invalid private listener origin');
  }

  async function request<T>(
    path: string, schema: z.ZodType<T>, method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    signal?: AbortSignal, body?: BodyInit, contentHeaders?: Record<string, string>,
  ): Promise<T> {
    const headers: Record<string, string> = { accept: 'application/json', ...contentHeaders };
    if (method !== 'GET') {
      const token = csrfToken(readCookie());
      if (!token) throw new PrivateApiError('csrf');
      headers['x-csrf-token'] = token;
    }

    let response: Response;
    try {
      response = await fetcher(`${origin}${path}`, {
        method, body, headers, signal, mode: 'cors', credentials: 'include',
        cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new PrivateApiError('connection');
    }

    const payload: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const code = errorResponse.safeParse(payload).data?.error.code;
      if (response.status === 401) throw new PrivateApiError('auth');
      if (response.status === 404 && method === 'POST' && path === outcomes) throw new PrivateApiError('scenarioNotFound');
      if (response.status === 409) {
        if (code === 'VERSION_HISTORY_LIMIT') throw new PrivateApiError('versionHistoryLimit');
        if (code === 'BUSY') throw new PrivateApiError('busy');
        if (code === 'CONFLICT' && method === 'PATCH') throw new PrivateApiError('conflict');
      }
      if (response.status === 413) throw new PrivateApiError('tooLarge');
      if (code === 'SESSION_UNAVAILABLE') throw new PrivateApiError('sessionUnavailable');
      if (code === 'CSRF_INVALID') throw new PrivateApiError('csrf');
      if (code === 'EXTRACTION_EMPTY') throw new PrivateApiError('empty');
      if (code === 'TOOL_UNAVAILABLE') throw new PrivateApiError('toolUnavailable');
      if (code === 'SANDBOX_UNAVAILABLE') throw new PrivateApiError('sandboxUnavailable');
      if (code === 'RESOURCE_LIMIT_UNAVAILABLE') throw new PrivateApiError('resourceLimitUnavailable');
      if (code === 'AGGREGATE_LIMIT_UNAVAILABLE') throw new PrivateApiError('aggregateLimitUnavailable');
      if (code?.startsWith('EXTRACTION_')) throw new PrivateApiError('extraction');
      throw new PrivateApiError('rejected');
    }
    const parsed = schema.safeParse(payload);
    if (!parsed.success) throw new PrivateApiError('invalid');
    return parsed.data;
  }

  const json = { 'content-type': 'application/json' };
  return {
    async list(signal?: AbortSignal, cursor: string | null = null) {
      const path = cursor === null ? documents : `${documents}?cursor=${encodeURIComponent(cursor)}`;
      return request(path, documentList, 'GET', signal);
    },
    async upload(file: File, type: string, signal?: AbortSignal) {
      return (await request(documents, documentResponse, 'POST', signal, file, {
        'content-type': 'application/octet-stream',
        'x-knowledge-name': encodeURIComponent(file.name),
        'x-knowledge-type': type,
        'x-knowledge-consent': 'accepted',
      })).document;
    },
    async update(id: string, update: ReviewUpdate, signal?: AbortSignal) {
      return (await request(documentPath(id), documentResponse, 'PATCH', signal, JSON.stringify(update), json)).document;
    },
    async remove(id: string, signal?: AbortSignal) {
      return request(documentPath(id), deleteResponse, 'DELETE', signal);
    },
    async versions(id: string, signal?: AbortSignal) {
      return (await request(`${documentPath(id)}/versions`, versionsResponse, 'GET', signal)).versions;
    },
    async search(query: string, signal?: AbortSignal) {
      return (await request('/api/v1/knowledge/search', searchResponse, 'POST', signal, JSON.stringify({ query }), json)).results;
    },
    async recordOutcome({ scenarioId, outcome, note, acknowledged }: ReviewedOutcome, signal?: AbortSignal) {
      return (await request(outcomes, documentResponse, 'POST', signal,
        JSON.stringify({ scenarioId, outcome, note, acknowledged }), json)).document;
    },
  };
}
