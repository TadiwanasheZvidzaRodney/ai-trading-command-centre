import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { KnowledgeError, type KnowledgeCore, type KnowledgeView, type SourceType } from './core.js';

const idSchema = z.string().regex(/^[a-f0-9]{32}$/);
const reviewSchema = z.strictObject({
  reviewedText: z.string().max(1024 * 1024),
  reviewed: z.boolean(),
  included: z.boolean(),
  expectedRevision: z.number().int().nonnegative().safe(),
}).refine((value) => !value.included || value.reviewed);
const searchSchema = z.strictObject({ query: z.string().trim().min(1).max(256) });
const outcomeSchema = z.strictObject({
  scenarioId: z.string().regex(/^analysis_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i),
  outcome: z.enum(['confirmed', 'invalidated']),
  note: z.string().trim().min(1).max(4096),
  acknowledged: z.literal(true),
});

function document(record: KnowledgeView) {
  const file = record.files[0];
  if (record.files.length !== 1 || !file) throw new KnowledgeError('UNSUPPORTED_SUBMISSION');
  return {
    id: record.id,
    filename: file.label,
    mimeType: file.type,
    status: file.review ? 'reviewed' as const : 'needs_review' as const,
    extractedText: file.draft,
    reviewedText: file.review?.text ?? null,
    included: file.included,
    revision: file.revision,
    createdAt: record.createdAt,
    updatedAt: file.updatedAt,
  };
}

function sourceType(filename: string, value: string): SourceType | null {
  if (value === 'text/plain' || value === 'text/csv' || value === 'application/pdf' ||
      value === 'image/png' || value === 'image/jpeg') {
    if (value === 'text/plain' && filename.toLowerCase().endsWith('.csv')) return 'text/csv';
    return value;
  }
  if (value !== '' && value !== 'application/octet-stream' &&
      value !== 'application/vnd.ms-excel') return null;
  const extension = filename.toLowerCase().split('.').pop();
  if (extension === 'txt') return 'text/plain';
  if (extension === 'csv') return 'text/csv';
  if (extension === 'pdf') return 'application/pdf';
  if (extension === 'png') return 'image/png';
  if (extension === 'jpg' || extension === 'jpeg') return 'image/jpeg';
  return null;
}

function errorResponse(reply: FastifyReply, error: KnowledgeError): FastifyReply {
  const errors: Record<string, { status: number; message: string }> = {
    UNAUTHORIZED: { status: 401, message: 'Authentication required.' },
    RIGHTS_REQUIRED: { status: 400, message: 'Acknowledge your right to use this material.' },
    INVALID_INPUT: { status: 400, message: 'Invalid private request or file.' },
    INVALID_CONTENT: { status: 400, message: 'File content does not match a supported format.' },
    NOT_FOUND: { status: 404, message: 'Private document not found.' },
    CONFLICT: { status: 409, message: 'The document changed. Reload before saving.' },
    BUSY: { status: 409, message: 'Private storage is busy. Try again.' },
    EXTRACTION_LIMIT: { status: 413, message: 'Extracted content exceeds the local limit.' },
    TOOL_UNAVAILABLE: { status: 503, message: 'The required local PDF or OCR tool is unavailable.' },
    SANDBOX_UNAVAILABLE: { status: 503, message: 'The local extraction sandbox is unavailable.' },
    RESOURCE_LIMIT_UNAVAILABLE: { status: 503, message: 'The local extraction resource limiter is unavailable.' },
    AGGREGATE_LIMIT_UNAVAILABLE: { status: 503, message: 'PDF and image extraction is unavailable until aggregate resource containment is verified.' },
    EXTRACTION_TIMEOUT: { status: 422, message: 'Local extraction timed out.' },
    EXTRACTION_EMPTY: { status: 422, message: 'Local extraction found no text.' },
    EXTRACTION_FAILED: { status: 422, message: 'Local extraction failed.' },
    SEARCH_LIMIT: { status: 503, message: 'Private storage exceeds the search limit.' },
    VERSION_HISTORY_LIMIT: { status: 409, message: 'The private review history limit has been reached.' },
  };
  const detail = errors[error.code] ?? { status: 503, message: 'Private storage is unavailable.' };
  return reply.code(detail.status).send({ error: { code: error.code, message: detail.message } });
}

async function operation<T>(reply: FastifyReply, action: () => Promise<T>): Promise<T | FastifyReply> {
  try { return await action(); } catch (error) {
    if (error instanceof KnowledgeError) return errorResponse(reply, error);
    throw error;
  }
}

function owner(request: FastifyRequest, store: KnowledgeCore) {
  if (!request.auth || request.auth.mode !== 'session') throw new KnowledgeError('UNAUTHORIZED');
  return store.forUser(request.auth.user.id);
}

export async function registerKnowledgeRoutes(
  app: FastifyInstance,
  options: { store: KnowledgeCore; scenarioExists(id: string): Promise<boolean> },
): Promise<void> {
  app.addContentTypeParser('application/octet-stream', {
    parseAs: 'buffer', bodyLimit: 10 * 1024 * 1024,
  }, (_request, body, done) => done(null, body));

  app.get<{ Querystring: { cursor?: string } }>('/api/v1/knowledge/documents', async (request, reply) =>
    operation(reply, async () => {
      const cursor = request.query.cursor;
      if (cursor !== undefined && !idSchema.safeParse(cursor).success) throw new KnowledgeError('INVALID_INPUT');
      const page = await owner(request, options.store).list(cursor);
      return { documents: page.items.map(document), nextCursor: page.nextCursor };
    }));

  app.get<{ Params: { id: string } }>('/api/v1/knowledge/documents/:id/versions', async (request, reply) =>
    operation(reply, async () => {
      if (!idSchema.safeParse(request.params.id).success) throw new KnowledgeError('INVALID_INPUT');
      const versions = await owner(request, options.store).listReviewVersions(request.params.id, 0);
      return { versions: versions.flatMap((version) => version.review ? [{
        revision: version.revision,
        text: version.review.text,
        included: version.included,
        updatedAt: version.updatedAt,
      }] : []) };
    }));

  app.post('/api/v1/knowledge/documents', async (request, reply) =>
    operation(reply, async () => {
      if (request.headers['x-knowledge-consent'] !== 'accepted') throw new KnowledgeError('RIGHTS_REQUIRED');
      const rawName = request.headers['x-knowledge-name'];
      const rawType = request.headers['x-knowledge-type'];
      if (typeof rawName !== 'string' || typeof rawType !== 'string' || !Buffer.isBuffer(request.body)) {
        throw new KnowledgeError('INVALID_INPUT');
      }
      let filename: string;
      try { filename = decodeURIComponent(rawName); } catch { throw new KnowledgeError('INVALID_INPUT'); }
      const type = sourceType(filename, rawType);
      if (!type) throw new KnowledgeError('INVALID_INPUT');
      if (type === 'application/pdf' || type === 'image/png' || type === 'image/jpeg') {
        throw new KnowledgeError('AGGREGATE_LIMIT_UNAVAILABLE');
      }
      const result = await owner(request, options.store).submit(true, [{
        label: filename, type, bytes: request.body,
      }]);
      return reply.code(201).send({ document: document(result) });
    }));

  app.patch<{ Params: { id: string } }>('/api/v1/knowledge/documents/:id', async (request, reply) =>
    operation(reply, async () => {
      const input = reviewSchema.safeParse(request.body);
      if (!idSchema.safeParse(request.params.id).success || !input.success) throw new KnowledgeError('INVALID_INPUT');
      const owned = owner(request, options.store);
      const current = await owned.get(request.params.id);
      if (current.files.length !== 1 || !current.files[0]) throw new KnowledgeError('UNSUPPORTED_SUBMISSION');
      const review = input.data.reviewed ? {
        text: input.data.reviewedText,
        annotation: current.files[0].review?.annotation ?? '',
        included: input.data.included,
      } : null;
      const result = await owned.review(request.params.id, 0, input.data.expectedRevision, review);
      return { document: document(result) };
    }));

  app.delete<{ Params: { id: string } }>('/api/v1/knowledge/documents/:id', async (request, reply) =>
    operation(reply, async () => {
      if (!idSchema.safeParse(request.params.id).success) throw new KnowledgeError('INVALID_INPUT');
      await owner(request, options.store).delete(request.params.id);
      return { ok: true };
    }));

  app.post('/api/v1/knowledge/search', async (request, reply) =>
    operation(reply, async () => {
      const input = searchSchema.safeParse(request.body);
      if (!input.success) throw new KnowledgeError('INVALID_INPUT');
      const results = await owner(request, options.store).search(input.data.query);
      return { results: results.map((item) => {
        const index = item.text.toLowerCase().indexOf(input.data.query.toLowerCase());
        const start = Math.max(0, index - 100);
        return {
          id: item.submissionId, filename: item.label,
          excerpt: item.text.slice(start, start + 500), version: item.revision,
        };
      }) };
    }));

  app.post('/api/v1/knowledge/outcomes', async (request, reply) =>
    operation(reply, async () => {
      const input = outcomeSchema.safeParse(request.body);
      if (!input.success) throw new KnowledgeError('INVALID_INPUT');
      const owned = owner(request, options.store);
      if (!await options.scenarioExists(input.data.scenarioId)) throw new KnowledgeError('NOT_FOUND');
      const text = `Saved report: ${input.data.scenarioId}\nUser assessment: ${input.data.outcome}\n\n${input.data.note}`;
      const created = await owned.submit(true, [{
        label: 'Reviewed scenario outcome.txt', type: 'text/plain', bytes: Buffer.from(text),
      }]);
      const review = { text, annotation: '', included: true };
      const reviewed = await owned.review(created.id, 0, 0, review);
      return reply.code(201).send({ document: document(reviewed) });
    }));
}
