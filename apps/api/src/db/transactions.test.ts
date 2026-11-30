import type { ClientSession, Db } from 'mongodb';
import { describe, expect, it, vi } from 'vitest';
import { withPaperTransaction } from './transactions.js';

describe('paper Mongo transactions', () => {
  it('serializes risk decisions with a transactional account guard', async () => {
    const calls: string[] = [];
    const session = {
      withTransaction: vi.fn(async (callback: () => Promise<unknown>) => {
        calls.push('begin');
        await callback();
        calls.push('commit');
      }),
      endSession: vi.fn(async () => {
        calls.push('end');
      }),
    };
    const client = { startSession: vi.fn(() => session) };
    const settings = {
      updateOne: vi.fn(async () => {
        calls.push('serialize');
      }),
    };
    const db = { client, collection: vi.fn(() => settings) } as unknown as Db;
    const operation = vi.fn(async (actual?: ClientSession) => {
      expect(actual).toBe(session);
      calls.push('operation');
      return 42;
    });

    await expect(withPaperTransaction(db, operation)).resolves.toBe(42);
    expect(calls).toEqual(['begin', 'serialize', 'operation', 'commit', 'end']);
    expect(settings.updateOne).toHaveBeenCalledWith(
      { key: 'paper-account-serialization' },
      { $inc: { version: 1 }, $setOnInsert: { key: 'paper-account-serialization' } },
      { upsert: true, session },
    );
  });

  it('cleans up sessions and maps standalone Mongo errors to an actionable API error', async () => {
    const session = {
      withTransaction: vi.fn(async () => {
        throw Object.assign(
          new Error('Transaction numbers are only allowed on a replica set member or mongos'),
          { code: 20 },
        );
      }),
      endSession: vi.fn(async () => undefined),
    };
    const db = {
      client: { startSession: () => session },
      collection: () => ({ updateOne: vi.fn() }),
    } as unknown as Db;
    await expect(withPaperTransaction(db, async () => 'never')).rejects.toMatchObject({
      statusCode: 503,
      code: 'TRANSACTIONS_REQUIRED',
    });
    expect(session.endSession).toHaveBeenCalledOnce();
  });

  it('supports in-memory database test doubles without a Mongo client', async () => {
    const db = { collection: () => ({}) } as unknown as Db;
    await expect(withPaperTransaction(db, async () => 'done')).resolves.toBe('done');
  });
});
