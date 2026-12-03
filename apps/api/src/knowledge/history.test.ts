import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KnowledgeCore, type UserKnowledge } from './core.js';

const userId = 'a'.repeat(32);
let root: string;
let core: UserKnowledge;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'knowledge-history-test-'));
  core = (await KnowledgeCore.open(root)).forUser(userId);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function submit() {
  return core.submit(true, [{
    label: 'Synthetic source', type: 'text/plain', bytes: Buffer.from('synthetic source bytes sentinel'),
  }]);
}

describe('durable reviewed knowledge versions', () => {
  it('retains attributed revisions across correction, exclusion, re-review and clearing', async () => {
    const item = await submit();
    expect(await core.listReviewVersions(item.id, 0)).toEqual([]);
    await core.review(item.id, 0, 0, { text: 'first lesson', annotation: 'first annotation' });
    await core.review(item.id, 0, 1, { text: 'corrected lesson', annotation: 'second annotation' });
    await core.setIncluded(item.id, 0, 2, false);
    await core.review(item.id, 0, 3, { text: 'excluded correction', annotation: 'third annotation' });
    await core.review(item.id, 0, 4, null);
    const reopened = (await KnowledgeCore.open(root)).forUser(userId);
    const versions = await reopened.listReviewVersions(item.id, 0);
    expect(versions.map((version) => version.revision)).toEqual([1, 2, 3, 4, 5]);
    expect(versions[0]).toMatchObject({
      submissionId: item.id, fileIndex: 0, label: 'Synthetic source', type: 'text/plain',
      extraction: 'text', included: true, review: { text: 'first lesson', annotation: 'first annotation' },
    });
    expect(versions[2]).toMatchObject({ included: false, review: { text: 'corrected lesson', annotation: 'second annotation' } });
    expect(versions[4]).toMatchObject({ included: false, review: null });
    expect(await reopened.getReviewVersion(item.id, 0, 1)).toEqual(versions[0]);
    expect(JSON.stringify(versions)).not.toContain('synthetic source bytes sentinel');
    expect(JSON.stringify(await reopened.get(item.id))).not.toContain('first annotation');
    await expect(reopened.getReviewVersion(item.id, 0, 0)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(reopened.getReviewVersion(item.id, 0, 6)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await reopened.search('lesson')).toEqual([]);
    await reopened.delete(item.id);
    await expect(reopened.listReviewVersions(item.id, 0)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('keeps account boundaries and revision checks for historic content', async () => {
    const item = await submit();
    await core.review(item.id, 0, 0, { text: 'approved', annotation: '' });
    await expect(core.review(item.id, 0, 0, { text: 'stale', annotation: '' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await core.listReviewVersions(item.id, 0)).length).toBe(1);
    const other = (await KnowledgeCore.open(root)).forUser('b'.repeat(32));
    await expect(other.listReviewVersions(item.id, 0)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(other.getReviewVersion(item.id, 0, 1)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(core.getReviewVersion(item.id, 0, -1)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('preserves legacy current reviews without inventing overwritten history', async () => {
    const item = await submit();
    await core.review(item.id, 0, 0, { text: 'old current', annotation: 'legacy note' });
    const filename = path.join(root, `user-${userId}`, `${item.id}.json`);
    const record = JSON.parse(await readFile(filename, 'utf8')) as {
      files: Array<{ revision: number; history?: unknown; included?: boolean }>;
    };
    const file = record.files[0];
    if (!file) throw new Error('missing fixture file');
    file.revision = 8;
    delete file.history;
    delete file.included;
    await writeFile(filename, JSON.stringify(record), { mode: 0o600 });
    expect((await core.listReviewVersions(item.id, 0)).map((version) => version.revision)).toEqual([8]);
    await expect(core.getReviewVersion(item.id, 0, 7)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await core.review(item.id, 0, 8, { text: 'new current', annotation: '' });
    expect((await core.getReviewVersion(item.id, 0, 8)).review).toEqual({ text: 'old current', annotation: 'legacy note' });
    expect((await core.listReviewVersions(item.id, 0)).map((version) => version.revision)).toEqual([8, 9]);
  });

  it('fails visibly at the bounded version limit without losing history, reserving exclusion', async () => {
    const item = await submit();
    for (let revision = 0; revision < 19; revision++) {
      await core.review(item.id, 0, revision, { text: `lesson ${revision + 1}`, annotation: '' });
    }
    await expect(core.review(item.id, 0, 19, { text: 'must not replace', annotation: '' })).rejects.toMatchObject({ code: 'VERSION_HISTORY_LIMIT' });
    expect((await core.getReviewVersion(item.id, 0, 1)).review?.text).toBe('lesson 1');
    expect((await core.get(item.id)).files[0]?.revision).toBe(19);
    await core.setIncluded(item.id, 0, 19, false);
    expect(await core.search('lesson')).toEqual([]);
    expect((await core.listReviewVersions(item.id, 0)).length).toBe(20);
    await expect(core.setIncluded(item.id, 0, 20, true)).rejects.toMatchObject({ code: 'VERSION_HISTORY_LIMIT' });
  });

  it('bounds retained history bytes and fails without altering the previous version', async () => {
    const item = await submit();
    const text = 'x'.repeat(1024 * 1024);
    let revision = 0;
    let stopped = false;
    for (let count = 0; count < 19; count++) {
      try {
        await core.review(item.id, 0, revision, { text, annotation: `synthetic ${count}` });
        revision++;
      } catch (error) {
        expect(error).toMatchObject({ code: 'VERSION_HISTORY_LIMIT' });
        stopped = true;
        break;
      }
    }
    expect(stopped).toBe(true);
    expect(revision).toBeGreaterThan(0);
    expect((await core.get(item.id)).files[0]?.revision).toBe(revision);
    expect((await core.getReviewVersion(item.id, 0, 1)).review?.text).toHaveLength(1024 * 1024);
    await core.setIncluded(item.id, 0, revision, false);
    expect(await core.search('synthetic')).toEqual([]);
  });

  it('reserves enough bounded space to exclude all reviewed files in one submission', async () => {
    const item = await core.submit(true, [
      { label: 'One', type: 'text/plain', bytes: Buffer.from('synthetic one') },
      { label: 'Two', type: 'text/plain', bytes: Buffer.from('synthetic two') },
    ]);
    const text = 'x'.repeat(1024 * 1024);
    await core.review(item.id, 0, 0, { text, annotation: '' });
    await core.review(item.id, 1, 0, { text, annotation: '' });
    let revision = 1;
    let stopped = false;
    for (let count = 0; count < 15; count++) {
      try {
        await core.review(item.id, 0, revision, { text, annotation: `revision ${revision}` });
        revision++;
      } catch (error) {
        expect(error).toMatchObject({ code: 'VERSION_HISTORY_LIMIT' });
        stopped = true;
        break;
      }
    }
    expect(stopped).toBe(true);
    await core.setIncluded(item.id, 0, revision, false);
    await core.setIncluded(item.id, 1, 1, false);
    expect(await core.search('x')).toEqual([]);
  });

  it('serializes competing review changes without losing the cited revision', async () => {
    const item = await submit();
    await core.review(item.id, 0, 0, { text: 'first', annotation: '' });
    const attempts = await Promise.allSettled([
      core.review(item.id, 0, 1, { text: 'second', annotation: '' }),
      core.setIncluded(item.id, 0, 1, false),
    ]);
    expect(attempts.filter((attempt) => attempt.status === 'fulfilled')).toHaveLength(1);
    expect((await core.listReviewVersions(item.id, 0)).map((version) => version.revision)).toEqual([1, 2]);
    expect((await core.getReviewVersion(item.id, 0, 1)).review?.text).toBe('first');
    await expect(core.review(item.id, 0, 1, { text: 'stale', annotation: '' })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('fails closed if stored review history is malformed', async () => {
    const item = await submit();
    await core.review(item.id, 0, 0, { text: 'current', annotation: '' });
    const filename = path.join(root, `user-${userId}`, `${item.id}.json`);
    const record = JSON.parse(await readFile(filename, 'utf8')) as {
      files: Array<{ history?: unknown }>;
    };
    const file = record.files[0];
    if (!file) throw new Error('missing fixture file');
    file.history = [{ revision: 1, review: null, included: false, updatedAt: 'synthetic' }];
    await writeFile(filename, JSON.stringify(record), { mode: 0o600 });
    await expect(core.listReviewVersions(item.id, 0)).rejects.toMatchObject({ code: 'STORAGE_ERROR' });
  });

  it('does not send or log review history and does not expose it through ordinary views', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const log = vi.spyOn(console, 'log');
    const warn = vi.spyOn(console, 'warn');
    const error = vi.spyOn(console, 'error');
    try {
      const item = await submit();
      await core.review(item.id, 0, 0, { text: 'synthetic historical text', annotation: 'synthetic private note' });
      await core.review(item.id, 0, 1, { text: 'synthetic current text', annotation: '' });
      await core.listReviewVersions(item.id, 0);
      expect(JSON.stringify(await core.get(item.id))).not.toContain('synthetic private note');
      expect(JSON.stringify(await core.list())).not.toContain('synthetic private note');
      expect(fetch).not.toHaveBeenCalled();
      expect(log).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
      log.mockRestore();
      warn.mockRestore();
      error.mockRestore();
    }
  });
});
