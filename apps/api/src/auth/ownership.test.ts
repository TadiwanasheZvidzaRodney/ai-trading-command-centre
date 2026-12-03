import bcrypt from 'bcryptjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Db } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { KnowledgeCore } from '../knowledge/core.js';
import { AuthService } from './service.js';
import { hashToken, SessionService } from './session.js';

type Doc = Record<string, unknown>;

class Collection {
  docs: Doc[] = [];
  async findOne(query: Doc): Promise<Doc | null> {
    const doc = this.docs.find((item) => Object.entries(query).every(([key, value]) => {
      if (value && typeof value === 'object' && '$gt' in value) {
        return (item[key] as Date) > (value as { $gt: Date }).$gt;
      }
      return item[key] === value;
    }));
    return doc ? { ...doc } : null;
  }
  async insertOne(doc: Doc) {
    if (doc._id !== undefined && this.docs.some((item) => item._id === doc._id)) {
      throw Object.assign(new Error('duplicate'), { code: 11000 });
    }
    this.docs.push({ ...doc, _id: doc._id ?? `fixture-${this.docs.length}` });
    return { acknowledged: true };
  }
  async updateOne(query: Doc, update: { $set: Doc }) {
    const doc = this.docs.find((item) => Object.entries(query).every(([key, value]) => item[key] === value));
    if (doc) Object.assign(doc, update.$set);
    return { matchedCount: doc ? 1 : 0 };
  }
  async deleteOne(query: Doc) {
    const index = this.docs.findIndex((item) => Object.entries(query).every(([key, value]) => item[key] === value));
    if (index >= 0) this.docs.splice(index, 1);
  }
  async deleteMany(query: Doc) {
    this.docs = this.docs.filter((item) => !Object.entries(query).every(([key, value]) => item[key] === value));
  }
}

function database() {
  const collections = new Map<string, Collection>();
  const db = { collection: (name: string) => {
    let collection = collections.get(name);
    if (!collection) { collection = new Collection(); collections.set(name, collection); }
    return collection;
  } } as unknown as Db;
  return { db, collections };
}
const meta = { ip: '127.0.0.1', userAgent: 'synthetic' };

describe('configured account identity and session generations', () => {
  it('migrates legacy owner fail-closed and keeps identity for unchanged configuration', async () => {
    const { db } = database();
    const hash = await bcrypt.hash('synthetic-password', 4);
    await db.collection('users').insertOne({ id: 'owner', username: 'alpha', passwordHash: hash });
    await db.collection('sessions').insertOne({ tokenHash: hashToken('legacy'), userId: 'owner', username: 'alpha', expiresAt: new Date(Date.now() + 100_000) });
    const auth = new AuthService(db);
    const sessions = new SessionService(db, 1);
    await auth.seed('alpha', hash);
    const user = await auth.verify('alpha', 'synthetic-password');
    expect(user?.id).toMatch(/^[a-f0-9]{32}$/);
    expect(user?.id).not.toBe('owner');
    await auth.seed('alpha', hash);
    expect((await auth.verify('alpha', 'synthetic-password'))?.id).toBe(user?.id);
    expect(await sessions.resolve('legacy')).toBeNull();
    expect(JSON.stringify(user)).not.toContain('generation');
  });

  it('invalidates sessions but preserves ownership on password rotation', async () => {
    const { db } = database();
    const auth = new AuthService(db);
    const sessions = new SessionService(db, 1);
    const oldHash = await bcrypt.hash('synthetic-old', 4);
    const newHash = await bcrypt.hash('synthetic-new', 4);
    await auth.seed('alpha', oldHash);
    const user = await auth.verify('alpha', 'synthetic-old');
    if (!user) throw new Error('fixture login failed');
    const session = await sessions.create(user, meta);
    expect((await sessions.resolve(session.token))?.user.id).toBe(user.id);
    await auth.seed('alpha', newHash);
    expect(await sessions.resolve(session.token)).toBeNull();
    expect(await auth.verify('alpha', 'synthetic-old')).toBeNull();
    expect((await auth.verify('alpha', 'synthetic-new'))?.id).toBe(user.id);
    await expect(sessions.create(user, meta)).rejects.toThrow('AUTH_STALE');
  });

  it('rotates ownership for a different configured account and rejects old sessions', async () => {
    const { db } = database();
    const auth = new AuthService(db);
    const sessions = new SessionService(db, 1);
    const hash = await bcrypt.hash('synthetic-password', 4);
    await auth.seed('alpha', hash);
    const old = await auth.verify('alpha', 'synthetic-password');
    if (!old) throw new Error('fixture login failed');
    const session = await sessions.create(old, meta);
    await auth.seed('beta', hash);
    const next = await auth.verify('beta', 'synthetic-password');
    expect(next?.id).not.toBe(old.id);
    expect(await sessions.resolve(session.token)).toBeNull();
    expect(await auth.verify('alpha', 'synthetic-password')).toBeNull();
    await expect(sessions.create(old, meta)).rejects.toThrow('AUTH_STALE');
    await auth.seed('alpha', hash);
    expect((await auth.verify('alpha', 'synthetic-password'))?.id).not.toBe(old.id);
  });

  it('fails closed for forged or pre-migration users and sessions', async () => {
    const { db } = database();
    const auth = new AuthService(db);
    const sessions = new SessionService(db, 1);
    await auth.seed('alpha', await bcrypt.hash('synthetic', 4));
    await expect(sessions.create({ id: 'owner', username: 'alpha' }, meta)).rejects.toThrow('AUTH_STALE');
    expect(await sessions.resolve('not-a-session')).toBeNull();
  });

  it('scopes knowledge to the current account and blocks surviving sessions after change', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'auth-knowledge-test-'));
    try {
      const { db } = database();
      const auth = new AuthService(db);
      const sessions = new SessionService(db, 1);
      const hash = await bcrypt.hash('synthetic-password', 4);
      const knowledge = await KnowledgeCore.open(root);
      await auth.seed('alpha', hash);
      const alpha = await auth.verify('alpha', 'synthetic-password');
      if (!alpha) throw new Error('fixture login failed');
      const oldSession = await sessions.create(alpha, meta);
      const source = knowledge.forUser(alpha.id);
      const item = await source.submit(true, [{ label: 'synthetic', type: 'text/plain', bytes: Buffer.from('synthetic keyword') }]);
      await source.review(item.id, 0, 0, { text: 'synthetic keyword', annotation: '' });
      const newHash = await bcrypt.hash('synthetic-new', 4);
      await auth.seed('alpha', newHash);
      expect(await sessions.resolve(oldSession.token)).toBeNull();
      const rotated = await auth.verify('alpha', 'synthetic-new');
      if (!rotated) throw new Error('fixture login failed');
      expect(rotated.id).toBe(alpha.id);
      expect((await knowledge.forUser(rotated.id).search('keyword')).length).toBe(1);
      const rotatedSession = await sessions.create(rotated, meta);
      await auth.seed('beta', hash);
      expect(await sessions.resolve(rotatedSession.token)).toBeNull();
      const beta = await auth.verify('beta', 'synthetic-password');
      if (!beta) throw new Error('fixture login failed');
      expect(await knowledge.forUser(beta.id).search('keyword')).toEqual([]);
      await expect(knowledge.forUser(beta.id).get(item.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('handles competing initial configurations without silently merging accounts', async () => {
    const { db } = database();
    const auth = new AuthService(db);
    const hash = await bcrypt.hash('synthetic', 4);
    const outcomes = await Promise.allSettled([auth.seed('alpha', hash), auth.seed('beta', hash)]);
    expect(outcomes.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.filter((result) => result.status === 'rejected')).toHaveLength(1);
  });

  it('fails closed on competing changes to an existing account', async () => {
    const { db } = database();
    const auth = new AuthService(db);
    const hash = await bcrypt.hash('synthetic', 4);
    await auth.seed('alpha', hash);
    const outcomes = await Promise.allSettled([auth.seed('beta', hash), auth.seed('gamma', hash)]);
    expect(outcomes.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.filter((result) => result.status === 'rejected')).toHaveLength(1);
  });
});
