import { describe, expect, it, vi } from 'vitest';
import type { KnowledgeDocument } from './private-api';
import { MAX_FILE_BYTES, fileType, filenameProblem, inclusionChange, reviewChange, searchReviewed, uploadBatch } from './private-workflow';

const draft: KnowledgeDocument = {
  id: 'draft', filename: 'fixture.txt', mimeType: 'text/plain', status: 'needs_review',
  extractedText: 'draft', reviewedText: null, included: false, createdAt: '', updatedAt: '', revision: 2,
};
const reviewed: KnowledgeDocument = {
  ...draft, id: 'reviewed', status: 'reviewed', reviewedText: 'approved', included: true,
};

describe('private library workflow', () => {
  it('accepts supported browser MIME types or an allowed extension for an unknown MIME', () => {
    for (const [name, type] of [
      ['x.txt', 'text/plain'], ['x.csv', 'text/csv'], ['x.pdf', 'application/pdf'],
      ['x.png', 'image/png'], ['x.jpeg', 'image/jpeg'],
    ] as const) expect(fileType(new File(['x'], name, { type }))).toBe(type);
    expect(fileType(new File(['x'], 'fixture.CSV'))).toBe('.csv');
    expect(fileType(new File(['x'], 'fixture.exe'))).toBeNull();
    expect(fileType(new File(['x'], 'fixture.pdf', { type: 'image/gif' }))).toBeNull();
  });

  it('rejects path separators, controls, and file names longer than 120 characters', () => {
    expect(filenameProblem('a'.repeat(116) + '.txt')).toBeNull();
    for (const name of ['dir/file.txt', 'dir\\file.txt', 'a\nb.txt', 'a'.repeat(117) + '.txt']) {
      expect(filenameProblem(name)).toMatch(/filename/i);
    }
  });

  it('blocks unconsented and over-count selections before making any calls', async () => {
    const send = vi.fn();
    const update = vi.fn();
    const file = new File(['x'], 'fixture.txt');
    const signal = new AbortController().signal;
    await expect(uploadBatch([file], false, send, update, signal)).rejects.toThrow(/rights/i);
    await expect(uploadBatch(Array(21).fill(file), true, send, update, signal)).rejects.toThrow(/20/);
    expect(send).not.toHaveBeenCalled();
  });

  it('uploads sequentially, continues after failure, and skips oversized and unsupported files', async () => {
    const files = [
      new File(['x'], 'first.txt'), new File(['x'], 'second.txt'),
      new File([new Uint8Array(MAX_FILE_BYTES + 1)], 'big.txt'), new File(['x'], 'bad.exe'),
    ];
    let failFirst!: () => void;
    const send = vi.fn()
      .mockImplementationOnce(() => new Promise((_res, reject) => {
        failFirst = () => reject(new Error('raw error not for display'));
      }))
      .mockResolvedValueOnce(draft);
    const update = vi.fn();
    const batch = uploadBatch(files, true, send, update, new AbortController().signal);
    expect(send).toHaveBeenCalledTimes(1);
    failFirst();
    await batch;
    expect(send).toHaveBeenCalledTimes(2);
    expect(update.mock.calls.map(([item]) => item.status)).toEqual([
      'uploading', 'failed', 'uploading', 'uploaded', 'failed', 'failed',
    ]);
    expect(update.mock.calls[1]?.[0].message).not.toContain('raw error');
    expect(update.mock.calls[4]?.[0].message).toContain('10 MiB');
  });

  it('requires explicit nonblank review and changes inclusion separately for saved reviewed text', () => {
    expect(reviewChange('  ', draft.revision)).toBeNull();
    expect(reviewChange(' corrected ', draft.revision)).toEqual({ reviewedText: ' corrected ', reviewed: true, included: false, expectedRevision: 2 });
    expect(inclusionChange({ ...draft, included: true })).toBeNull();
    expect(inclusionChange(reviewed)).toEqual({ reviewedText: 'approved', reviewed: true, included: false, expectedRevision: 2 });
    expect(inclusionChange({ ...reviewed, included: false })).toEqual({ reviewedText: 'approved', reviewed: true, included: true, expectedRevision: 2 });
  });

  it('only displays citations still eligible in the local document list after the search', async () => {
    const excluded = { ...reviewed, id: 'excluded', included: false };
    const results = [draft, reviewed, excluded, { ...reviewed, id: 'missing' }].map(
      ({ id, filename }) => ({ id, filename, excerpt: 'fixture', version: 1 }),
    );
    const api = {
      search: vi.fn().mockResolvedValue(results),
      list: vi.fn()
        .mockResolvedValueOnce({ documents: [{ ...draft, included: true }, excluded], nextCursor: 'page-two' })
        .mockResolvedValueOnce({ documents: [reviewed], nextCursor: null }),
    };
    const signal = new AbortController().signal;
    await expect(searchReviewed(api, ' fixture ', signal)).resolves.toEqual([results[1]]);
    expect(api.search).toHaveBeenCalledWith('fixture', signal);
    expect(api.list).toHaveBeenNthCalledWith(1, signal, null);
    expect(api.list).toHaveBeenNthCalledWith(2, signal, 'page-two');
  });
});
