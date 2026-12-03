import {
  isPrivateAuthError,
  privateErrorMessage,
  type KnowledgeDocument,
  type PrivateApi,
  type ReviewUpdate,
} from './private-api';

export const MAX_FILES = 20;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
const extensions = ['.txt', '.csv', '.pdf', '.png', '.jpg', '.jpeg'];
const mimeTypes = ['text/plain', 'text/csv', 'application/pdf', 'image/png', 'image/jpeg'];
export const FILE_ACCEPT = [...extensions, ...mimeTypes].join(',');

export function fileType(file: File): string | null {
  if (mimeTypes.includes(file.type)) return file.type;
  if (file.type && file.type !== 'application/octet-stream') return null;
  return extensions.find((extension) => file.name.toLowerCase().endsWith(extension)) ?? null;
}

export function filenameProblem(name: string) {
  if (!name.trim() || name.length > 120) return 'Filename must be 1–120 characters.';
  if ([...name].some((char) => char === '/' || char === '\\' ||
    char.charCodeAt(0) < 32 || (char.charCodeAt(0) >= 127 && char.charCodeAt(0) <= 159))) {
    return 'Filename cannot contain path separators or control characters.';
  }
  return null;
}

export type UploadProgress =
  | { index: number; status: 'uploading' }
  | { index: number; status: 'failed'; message: string }
  | { index: number; status: 'uploaded'; document: KnowledgeDocument };

export async function uploadBatch(
  files: File[],
  consent: boolean,
  send: PrivateApi['upload'],
  progress: (event: UploadProgress) => void,
  signal: AbortSignal,
) {
  if (!consent) throw new Error('Acknowledge upload rights before continuing.');
  if (files.length > MAX_FILES) throw new Error(`Select at most ${MAX_FILES} files.`);
  for (const [index, file] of files.entries()) {
    if (signal.aborted) return;
    const type = fileType(file);
    const invalid = filenameProblem(file.name) ?? (file.size > MAX_FILE_BYTES ? 'Exceeds 10 MiB.'
      : file.size === 0 ? 'This file is empty.'
      : !type ? 'Unsupported file type.' : null);
    if (invalid || !type) {
      progress({ index, status: 'failed', message: invalid ?? 'Unsupported file type.' });
      continue;
    }
    progress({ index, status: 'uploading' });
    try {
      const document = await send(file, type, signal);
      if (!signal.aborted) progress({ index, status: 'uploaded', document });
    } catch (error) {
      if (signal.aborted) return;
      if (isPrivateAuthError(error)) throw error;
      progress({ index, status: 'failed', message: privateErrorMessage(error, 'Could not upload this file.') });
    }
  }
}

export function reviewChange(text: string, expectedRevision: number): ReviewUpdate | null {
  return text.trim() ? { reviewedText: text, reviewed: true, included: false, expectedRevision } : null;
}

export function inclusionChange(doc: KnowledgeDocument): ReviewUpdate | null {
  return doc.status === 'reviewed' && doc.reviewedText?.trim()
    ? { reviewedText: doc.reviewedText, reviewed: true, included: !doc.included, expectedRevision: doc.revision }
    : null;
}

export async function findDocuments(api: Pick<PrivateApi, 'list'>, ids: string[], signal: AbortSignal) {
  const remaining = new Set(ids);
  const found: KnowledgeDocument[] = [];
  const visited = new Set<string>();
  let cursor: string | null = null;
  while (remaining.size && !signal.aborted) {
    if (cursor !== null) {
      if (visited.has(cursor)) throw new Error('Invalid private listing cursor.');
      visited.add(cursor);
    }
    const page = await api.list(signal, cursor);
    for (const doc of page.documents) {
      if (remaining.delete(doc.id)) found.push(doc);
    }
    if (page.nextCursor === null) break;
    cursor = page.nextCursor;
  }
  return found;
}

export async function searchReviewed(
  api: Pick<PrivateApi, 'search' | 'list'>, query: string, signal: AbortSignal,
) {
  const results = await api.search(query.trim(), signal);
  if (!results.length || signal.aborted) return [];
  // The result schema carries no review status. Recheck eligibility before rendering citations.
  const eligible = new Set((await findDocuments(api, results.map(({ id }) => id), signal))
    .filter((doc) => doc.included && inclusionChange(doc))
    .map((doc) => doc.id));
  return results.filter((result) => eligible.has(result.id));
}
