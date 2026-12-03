import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, lstat, mkdir, open, readdir, rename, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { TextDecoder } from 'node:util';
import { z } from 'zod';

const MAX_FILE = 10 * 1024 * 1024;
const MAX_SUBMISSION = 16 * 1024 * 1024;
const MAX_OUTPUT = 1024 * 1024;
const MAX_RECORD = 32 * 1024 * 1024;
const MAX_SCAN = 300 * 1024 * 1024;
const MAX_REVIEW_VERSIONS = 20;
const MAX_HISTORY_BYTES = 8 * 1024 * 1024;
const MAX_CHILD_ADDRESS_SPACE = 512 * 1024 * 1024;
const MAX_PIXELS = 25_000_000;
const ID = /^[a-f0-9]{32}$/;
const TYPES = ['text/plain', 'text/csv', 'application/pdf', 'image/png', 'image/jpeg'] as const;
export type SourceType = (typeof TYPES)[number];
export type Extraction = 'text' | 'csv' | 'pdf' | 'ocr';

export class KnowledgeError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = 'KnowledgeError';
  }
}
function fail(code: string): never { throw new KnowledgeError(code); }
const safeError = (error: unknown): never => {
  if (error instanceof KnowledgeError) throw error;
  throw new KnowledgeError('STORAGE_ERROR');
};
const textSchema = z.string().max(MAX_OUTPUT);
const storedReviewSchema = z.object({ text: textSchema, annotation: textSchema }).nullable();
const reviewSnapshotSchema = z.object({
  revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  updatedAt: z.string(),
  review: storedReviewSchema,
  included: z.boolean(),
}).refine((snapshot) => snapshot.review !== null || !snapshot.included);
const storedFileSchema = z.object({
  label: z.string().min(1).max(120),
  type: z.enum(TYPES),
  extraction: z.enum(['text', 'csv', 'pdf', 'ocr']),
  source: z.string().max(Math.ceil(MAX_FILE / 3) * 4),
  draft: textSchema,
  review: storedReviewSchema,
  included: z.boolean().optional(),
  revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  updatedAt: z.string().optional(),
  history: z.array(reviewSnapshotSchema).max(MAX_REVIEW_VERSIONS - 1).optional(),
}).refine((file) => {
  if (file.review === null && file.included === true) return false;
  let previous = -1;
  for (const snapshot of file.history ?? []) {
    if (snapshot.revision <= previous || snapshot.revision >= file.revision) return false;
    previous = snapshot.revision;
  }
  return true;
});
const recordSchema = z.object({
  version: z.literal(1),
  id: z.string().regex(ID),
  createdAt: z.string(),
  rightsAcknowledged: z.literal(true),
  files: z.array(storedFileSchema).min(1).max(20),
});
type RecordData = z.infer<typeof recordSchema>;
export type Review = { text: string; annotation: string; included?: boolean };
export type KnowledgeInput = { label: string; type: SourceType; bytes: Buffer };
export type KnowledgeView = Omit<RecordData, 'files'> & {
  files: Array<Omit<RecordData['files'][number], 'source' | 'updatedAt' | 'included' | 'history'> & { updatedAt: string; included: boolean }>;
};
export type KnowledgeOptions = { pdfTool?: string; ocrTool?: string; timeoutMs?: number };
export type SearchResult = {
  submissionId: string; fileIndex: number; label: string; type: SourceType; extraction: Extraction;
  createdAt: string; revision: number; text: string; annotation: string;
};
export type ReviewVersion = {
  submissionId: string; fileIndex: number; label: string; type: SourceType; extraction: Extraction;
  createdAt: string; revision: number; updatedAt: string;
  review: { text: string; annotation: string } | null; included: boolean;
};

function decode(bytes: Buffer, normalizePageBreaks = false): string {
  try {
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const text = normalizePageBreaks ? decoded.replaceAll('\f', '\n') : decoded;
    if (hasControls(text, true)) return fail('INVALID_CONTENT');
    return text;
  } catch {
    return fail('INVALID_CONTENT');
  }
}

function hasControls(value: string, allowWhitespace: boolean): boolean {
  for (const char of value) {
    const code = char.charCodeAt(0);
    if ((code < 32 || code === 127) && !(allowWhitespace && (code === 9 || code === 10 || code === 13))) return true;
  }
  return false;
}

function validateCsv(text: string): void {
  let quoted = false;
  let closed = false;
  let start = true;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') i++;
        else { quoted = false; closed = true; }
      }
    } else if (c === ',' || c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      start = true;
      closed = false;
    } else if (c === '"' && start) {
      quoted = true;
      start = false;
    } else {
      if (closed || c === '"') fail('INVALID_CONTENT');
      start = false;
    }
  }
  if (quoted) fail('INVALID_CONTENT');
}

function dimensions(width: number, height: number): void {
  if (!width || !height || width * height > MAX_PIXELS) fail('INVALID_CONTENT');
}

function validateImage(bytes: Buffer, type: SourceType): void {
  if (type === 'image/png') {
    if (bytes.length < 45 || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      || bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR') fail('INVALID_CONTENT');
    dimensions(bytes.readUInt32BE(16), bytes.readUInt32BE(20));
    let offset = 8;
    let imageData = false;
    while (offset + 12 <= bytes.length) {
      const length = bytes.readUInt32BE(offset);
      if (length > bytes.length - offset - 12) fail('INVALID_CONTENT');
      const name = bytes.toString('ascii', offset + 4, offset + 8);
      if (name === 'IDAT') imageData = true;
      offset += length + 12;
      if (name === 'IEND') {
        if (length !== 0 || !imageData || offset !== bytes.length) fail('INVALID_CONTENT');
        return;
      }
    }
    fail('INVALID_CONTENT');
  }
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8
    || bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9) fail('INVALID_CONTENT');
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset++] !== 0xff) fail('INVALID_CONTENT');
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === undefined) fail('INVALID_CONTENT');
    if (marker === 0xda || marker === 0xd9) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > bytes.length) fail('INVALID_CONTENT');
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) fail('INVALID_CONTENT');
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      if (length < 8) fail('INVALID_CONTENT');
      dimensions(bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3));
      return;
    }
    offset += length;
  }
  fail('INVALID_CONTENT');
}

function isIncluded(file: Pick<RecordData['files'][number], 'review' | 'included'>): boolean {
  return file.review !== null && (file.included ?? true);
}

function view(record: RecordData): KnowledgeView {
  return { ...record, files: record.files.map(({ source: _source, history: _history, ...file }) => ({
    ...file, included: isIncluded(file), updatedAt: file.updatedAt ?? record.createdAt,
  })) };
}

function currentSnapshot(record: RecordData, file: RecordData['files'][number]): z.infer<typeof reviewSnapshotSchema> {
  return {
    revision: file.revision,
    updatedAt: file.updatedAt ?? record.createdAt,
    review: file.review,
    included: isIncluded(file),
  };
}

function hasCurrentVersion(file: RecordData['files'][number]): boolean {
  return file.revision > 0 || file.review !== null;
}

function retainCurrent(record: RecordData, file: RecordData['files'][number]): void {
  if (hasCurrentVersion(file)) file.history = [...(file.history ?? []), currentSnapshot(record, file)];
}

function historyBytes(record: RecordData): number {
  return Buffer.byteLength(JSON.stringify(record.files.map((file) => file.history ?? [])));
}

/**
 * Reserve room for one future exclusion of every currently included file.
 * An exclusion can consume its final version slot/bytes; no existing version is discarded.
 */
function enforceHistoryCapacity(record: RecordData): void {
  const historySize = historyBytes(record);
  if (historySize > MAX_HISTORY_BYTES) fail('VERSION_HISTORY_LIMIT');
  let reserve = 0;
  for (const file of record.files) {
    const count = (file.history?.length ?? 0) + (hasCurrentVersion(file) ? 1 : 0);
    if (count > MAX_REVIEW_VERSIONS) fail('VERSION_HISTORY_LIMIT');
    if (isIncluded(file)) {
      if (count >= MAX_REVIEW_VERSIONS) fail('VERSION_HISTORY_LIMIT');
      reserve += Buffer.byteLength(JSON.stringify(currentSnapshot(record, file))) + 32;
    }
  }
  if (historySize + reserve > MAX_HISTORY_BYTES
    || Buffer.byteLength(JSON.stringify(record)) + reserve > MAX_RECORD) fail('VERSION_HISTORY_LIMIT');
}

async function runTool(executable: string, args: string[], input: Buffer, timeout: number): Promise<string> {
  try { await access(executable, constants.X_OK); } catch { return fail('TOOL_UNAVAILABLE'); }
  try { await access('/usr/bin/bwrap', constants.X_OK); } catch { return fail('SANDBOX_UNAVAILABLE'); }
  try { await access('/usr/bin/prlimit', constants.X_OK); } catch { return fail('RESOURCE_LIMIT_UNAVAILABLE'); }
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/prlimit', [
      `--as=${MAX_CHILD_ADDRESS_SPACE}:${MAX_CHILD_ADDRESS_SPACE}`, '--core=0', '--', '/usr/bin/bwrap',
      '--unshare-all', '--die-with-parent', '--new-session',
      '--ro-bind', '/usr', '/usr', '--ro-bind', '/lib', '/lib', '--ro-bind', '/lib64', '/lib64',
      '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp',
      '--clearenv', '--setenv', 'LANG', 'C.UTF-8', '--setenv', 'HOME', '/tmp', '--setenv', 'TMPDIR', '/tmp',
      '--ro-bind', executable, '/extractor', '--info-fd', '3', '--', '/extractor', ...args,
    ], {
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
      env: { LANG: 'C.UTF-8' },
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let sandboxStarted = false;
    let failure: string | undefined;
    child.stdio[3]?.on('data', () => { sandboxStarted = true; });
    const timer = setTimeout(() => { failure = 'EXTRACTION_TIMEOUT'; child.kill('SIGKILL'); }, timeout);
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUTPUT) { failure = 'EXTRACTION_LIMIT'; child.kill('SIGKILL'); }
      else chunks.push(chunk);
    });
    child.stderr.resume(); // Never retain diagnostic text from untrusted input.
    child.stdin.on('error', () => { /* exit status determines failure */ });
    child.on('error', () => { failure = 'RESOURCE_LIMIT_UNAVAILABLE'; });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (failure) return reject(new KnowledgeError(failure));
      if (code !== 0) return reject(new KnowledgeError(sandboxStarted ? 'EXTRACTION_FAILED' : 'SANDBOX_UNAVAILABLE'));
      try {
        const output = decode(Buffer.concat(chunks), true);
        if (!output.trim()) return reject(new KnowledgeError('EXTRACTION_EMPTY'));
        resolve(output);
      } catch {
        reject(new KnowledgeError('EXTRACTION_FAILED'));
      }
    });
    child.stdin.end(input);
  });
}

/**
 * Private local core only. The caller must enforce authentication/authorization.
 * The directory and its parents must be controlled by the local account.
 */
export class KnowledgeCore {
  private constructor(private readonly root: string, private readonly options: Required<KnowledgeOptions>) {}

  static async open(root: string, options: KnowledgeOptions = {}): Promise<KnowledgeCore> {
    if (!path.isAbsolute(root)) fail('INVALID_INPUT');
    const pdfTool = options.pdfTool ?? '/usr/bin/pdftotext';
    const ocrTool = options.ocrTool ?? '/usr/bin/tesseract';
    const timeoutMs = options.timeoutMs ?? 15_000;
    if (!path.isAbsolute(pdfTool) || !path.isAbsolute(ocrTool) || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) fail('INVALID_INPUT');
    try {
      try { await mkdir(root, { mode: 0o700 }); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      const info = await lstat(root);
      if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o777) !== 0o700
        || (typeof process.getuid === 'function' && info.uid !== process.getuid())) fail('STORAGE_ERROR');
      return new KnowledgeCore(root, { pdfTool, ocrTool, timeoutMs });
    } catch (error) { return safeError(error); }
  }

  /** Bind only a freshly authenticated, server-generated session user ID. */
  forUser(userId: string): UserKnowledge {
    if (typeof userId !== 'string' || !ID.test(userId)) fail('INVALID_INPUT');
    return new UserKnowledge(this.root, userId, this.options);
  }
}

class UserKnowledge {
  private readonly root: string;

  constructor(
    private readonly storeRoot: string,
    userId: string,
    private readonly options: Required<KnowledgeOptions>,
  ) {
    if (typeof userId !== 'string' || !ID.test(userId)) fail('INVALID_INPUT');
    this.root = path.join(storeRoot, `user-${userId}`);
  }

  private async locked<T>(operation: () => Promise<T>): Promise<T> {
    const lock = path.join(this.storeRoot, '.lock');
    try {
      try { await mkdir(lock, { mode: 0o700 }); } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') fail('BUSY');
        throw error;
      }
      try {
        let created = false;
        try { await mkdir(this.root, { mode: 0o700 }); created = true; } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        }
        const info = await lstat(this.root);
        if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o777) !== 0o700
          || (typeof process.getuid === 'function' && info.uid !== process.getuid())) fail('STORAGE_ERROR');
        if (created) {
          const directory = await open(this.storeRoot, constants.O_RDONLY);
          try { await directory.sync(); } finally { await directory.close(); }
        }
        return await operation();
      } finally { await rmdir(lock); }
    } catch (error) { return safeError(error); }
  }

  private filename(id: string): string {
    if (typeof id !== 'string' || !ID.test(id)) fail('INVALID_INPUT');
    return path.join(this.root, `${id}.json`);
  }

  private async read(id: string): Promise<RecordData> {
    const name = this.filename(id);
    try {
      const handle = await open(name, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const info = await handle.stat();
        if (!info.isFile() || info.size > MAX_RECORD || (info.mode & 0o777) !== 0o600) fail('STORAGE_ERROR');
        const record = recordSchema.parse(JSON.parse(await handle.readFile('utf8')));
        if (record.id !== id) fail('STORAGE_ERROR');
        if (historyBytes(record) > MAX_HISTORY_BYTES) fail('STORAGE_ERROR');
        return record;
      } finally { await handle.close(); }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') fail('NOT_FOUND');
      return safeError(error);
    }
  }

  private async write(record: RecordData): Promise<void> {
    const temp = path.join(this.root, `.tmp-${randomBytes(16).toString('hex')}`);
    let created = false;
    try {
      const serialized = JSON.stringify(record);
      if (Buffer.byteLength(serialized) > MAX_RECORD) fail('EXTRACTION_LIMIT');
      const handle = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      created = true;
      try {
        await handle.writeFile(serialized);
        await handle.sync();
      } finally { await handle.close(); }
      await rename(temp, this.filename(record.id));
      created = false;
      const directory = await open(this.root, constants.O_RDONLY);
      try { await directory.sync(); } finally { await directory.close(); }
    } finally {
      if (created) await rm(temp, { force: true });
    }
  }

  async submit(rightsAcknowledged: boolean, inputs: KnowledgeInput[]): Promise<KnowledgeView> {
    if (rightsAcknowledged !== true) fail('RIGHTS_REQUIRED');
    if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > 20) fail('INVALID_INPUT');
    // Validate all inputs before invoking any parser or writing anything.
    let totalBytes = 0;
    for (const input of inputs) {
      if (!input || typeof input.label !== 'string' || !input.label.trim() || input.label.length > 120
        || /[/\\]/.test(input.label) || hasControls(input.label, false) || !TYPES.includes(input.type)
        || !Buffer.isBuffer(input.bytes) || !input.bytes.length || input.bytes.length > MAX_FILE) fail('INVALID_INPUT');
      totalBytes += input.bytes.length;
      if (totalBytes > MAX_SUBMISSION) fail('SUBMISSION_LIMIT');
    }
    const copies = inputs.map((input) => ({ label: input.label, type: input.type, bytes: Buffer.from(input.bytes) }));
    for (const input of copies) {
      if (input.type === 'text/plain' || input.type === 'text/csv') {
        const text = decode(input.bytes);
        if (Buffer.byteLength(text) > MAX_OUTPUT) fail('EXTRACTION_LIMIT');
        if (input.type === 'text/csv') validateCsv(text);
      } else if (input.type === 'application/pdf') {
        if (!input.bytes.subarray(0, 8).toString('ascii').match(/^%PDF-\d\.\d$/)
          || !/%%EOF\s*$/.test(input.bytes.subarray(-1024).toString('latin1'))) fail('INVALID_CONTENT');
      } else validateImage(input.bytes, input.type);
    }
    return this.locked(async () => {
      const files: RecordData['files'] = [];
      for (const input of copies) {
        let draft: string;
        let extraction: Extraction;
        if (input.type === 'text/plain' || input.type === 'text/csv') {
          draft = decode(input.bytes);
          extraction = input.type === 'text/plain' ? 'text' : 'csv';
        } else {
          extraction = input.type === 'application/pdf' ? 'pdf' : 'ocr';
          draft = await runTool(
            extraction === 'pdf' ? this.options.pdfTool : this.options.ocrTool,
            extraction === 'pdf' ? ['-', '-'] : ['stdin', 'stdout'],
            input.bytes, this.options.timeoutMs,
          );
        }
        files.push({ label: input.label, type: input.type, source: input.bytes.toString('base64'), draft, extraction, review: null, included: false, revision: 0 });
      }
      const createdAt = new Date().toISOString();
      for (const file of files) file.updatedAt = createdAt;
      const record: RecordData = { version: 1, id: randomBytes(16).toString('hex'), createdAt, rightsAcknowledged: true, files };
      // Avoid replacing an existing record even in the astronomically unlikely event of an ID collision.
      try { await lstat(this.filename(record.id)); fail('CONFLICT'); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      await this.write(record);
      return view(record);
    });
  }

  async get(id: string): Promise<KnowledgeView> {
    return this.locked(async () => view(await this.read(id)));
  }

  async list(afterId?: string, limit = 20): Promise<{ items: KnowledgeView[]; nextCursor: string | null }> {
    if ((afterId !== undefined && (typeof afterId !== 'string' || !ID.test(afterId)))
      || !Number.isInteger(limit) || limit < 1 || limit > 50) fail('INVALID_INPUT');
    return this.locked(async () => {
      const names = (await readdir(this.root)).filter((name) => /^[a-f0-9]{32}\.json$/.test(name)).sort();
      if (names.length > 1000) fail('SEARCH_LIMIT');
      const ids = names.map((name) => name.slice(0, -5)).filter((id) => !afterId || id > afterId);
      const items: KnowledgeView[] = [];
      let scannedBytes = 0;
      for (const id of ids.slice(0, limit)) {
        const info = await lstat(this.filename(id));
        if (!info.isFile() || info.isSymbolicLink()) fail('STORAGE_ERROR');
        scannedBytes += info.size;
        if (scannedBytes > MAX_SCAN) fail('SEARCH_LIMIT');
        items.push(view(await this.read(id)));
      }
      return { items, nextCursor: ids.length > limit ? (items[items.length - 1]?.id ?? null) : null };
    });
  }

  async source(id: string, index: number): Promise<Buffer> {
    return this.locked(async () => {
      const record = await this.read(id);
      if (!Number.isInteger(index) || index < 0 || index >= record.files.length) fail('INVALID_INPUT');
      const file = record.files[index];
      if (!file) fail('INVALID_INPUT');
      const result = Buffer.from(file.source, 'base64');
      if (result.length > MAX_FILE || result.toString('base64') !== file.source) fail('STORAGE_ERROR');
      return result;
    });
  }

  async listReviewVersions(id: string, index: number): Promise<ReviewVersion[]> {
    if (!Number.isInteger(index) || index < 0) fail('INVALID_INPUT');
    return this.locked(async () => {
      const record = await this.read(id);
      const file = record.files[index];
      if (!file) fail('INVALID_INPUT');
      const snapshots = [...(file.history ?? [])];
      if (hasCurrentVersion(file)) snapshots.push(currentSnapshot(record, file));
      return snapshots.map((snapshot) => ({
        submissionId: record.id, fileIndex: index, label: file.label, type: file.type,
        extraction: file.extraction, createdAt: record.createdAt, ...snapshot,
      }));
    });
  }

  async getReviewVersion(id: string, index: number, revision: number): Promise<ReviewVersion> {
    if (!Number.isSafeInteger(revision) || revision < 0) fail('INVALID_INPUT');
    const versions = await this.listReviewVersions(id, index);
    const version = versions.find((candidate) => candidate.revision === revision);
    if (!version) fail('NOT_FOUND');
    return version;
  }

  async review(id: string, index: number, expectedRevision: number, review: Review | null): Promise<KnowledgeView> {
    if (!Number.isInteger(index) || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0
      || (review !== null && (!review || typeof review.text !== 'string' || !review.text.trim()
        || typeof review.annotation !== 'string' || Buffer.byteLength(review.text) > MAX_OUTPUT
        || Buffer.byteLength(review.annotation) > MAX_OUTPUT
        || (review.included !== undefined && typeof review.included !== 'boolean')))) fail('INVALID_INPUT');
    return this.locked(async () => {
      const record = await this.read(id);
      const file = record.files[index];
      if (!file) fail('INVALID_INPUT');
      if (file.revision !== expectedRevision) fail('CONFLICT');
      if (file.revision === Number.MAX_SAFE_INTEGER) fail('REVISION_LIMIT');
      const included = file.review === null ? true : isIncluded(file);
      retainCurrent(record, file);
      file.review = review === null ? null : { text: review.text, annotation: review.annotation };
      file.included = review === null ? false : (review.included ?? included);
      file.revision++;
      file.updatedAt = new Date().toISOString();
      enforceHistoryCapacity(record);
      await this.write(record);
      return view(record);
    });
  }

  async setIncluded(id: string, index: number, expectedRevision: number, included: boolean): Promise<KnowledgeView> {
    if (!Number.isInteger(index) || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0
      || typeof included !== 'boolean') fail('INVALID_INPUT');
    return this.locked(async () => {
      const record = await this.read(id);
      const file = record.files[index];
      if (!file) fail('INVALID_INPUT');
      if (file.revision !== expectedRevision) fail('CONFLICT');
      if (file.review === null) fail('INVALID_INPUT');
      if (file.included === included) return view(record);
      if (file.revision === Number.MAX_SAFE_INTEGER) fail('REVISION_LIMIT');
      retainCurrent(record, file);
      file.included = included;
      file.revision++;
      file.updatedAt = new Date().toISOString();
      enforceHistoryCapacity(record);
      await this.write(record);
      return view(record);
    });
  }

  async delete(id: string): Promise<void> {
    await this.locked(async () => {
      await this.read(id);
      await rm(this.filename(id));
      const directory = await open(this.root, constants.O_RDONLY);
      try { await directory.sync(); } finally { await directory.close(); }
    });
  }

  async search(query: string, limit = 20): Promise<SearchResult[]> {
    if (typeof query !== 'string' || !query.trim() || query.length > 256 || !Number.isInteger(limit) || limit < 1 || limit > 50) fail('INVALID_INPUT');
    return this.locked(async () => {
      const names = (await readdir(this.root)).filter((name) => /^[a-f0-9]{32}\.json$/.test(name)).sort();
      if (names.length > 1000) fail('SEARCH_LIMIT');
      const results: SearchResult[] = [];
      const needle = query.toLowerCase();
      let scannedBytes = 0;
      for (const name of names) {
        const info = await lstat(path.join(this.root, name));
        if (!info.isFile() || info.isSymbolicLink()) fail('STORAGE_ERROR');
        scannedBytes += info.size;
        if (scannedBytes > MAX_SCAN) fail('SEARCH_LIMIT');
        const record = await this.read(name.slice(0, -5));
        for (const [fileIndex, file] of record.files.entries()) {
          if (file.review && isIncluded(file) && `${file.review.text}\n${file.review.annotation}`.toLowerCase().includes(needle)) {
            results.push({ submissionId: record.id, fileIndex, label: file.label, type: file.type, extraction: file.extraction, createdAt: record.createdAt, revision: file.revision, ...file.review });
            if (results.length === limit) return results;
          }

        }
      }

      return results;
    });
  }
}

export type { UserKnowledge };
