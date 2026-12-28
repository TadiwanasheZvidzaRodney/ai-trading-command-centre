import type { Db } from 'mongodb';
import { describe, expect, it, vi } from 'vitest';
import { duplicateAudit } from './audit.js';

describe('read-only duplicate audit', () => {
  it('scopes records to the owner and their journal accounts and returns counts only', async () => {
    const find = vi.fn(() => ({
      toArray: async () => [
        {
          journal: {
            key: 'private-account',
            snapshot: { positions: [{ ticket: '111' }, { ticket: '111' }] },
          },
        },
      ],
    }));
    const aggregate = vi.fn(() => ({
      toArray: async () => [{ documents: 3, duplicateGroups: 1, extraDocuments: 1 }],
    }));
    const countDocuments = vi.fn(async () => 0);
    const collection = vi.fn((name: string) => ({
      find,
      aggregate,
      countDocuments,
      listIndexes: () => ({
        toArray: async () =>
          name === 'mt5_deals'
            ? [{ name: '_id_', key: { _id: 1 } }]
            : [
                {
                  name: 'mt5_candle_open',
                  key: { ownerId: 1, deviceId: 1, timeframe: 1, openUtc: 1 },
                  unique: true,
                },
              ],
      }),
    }));
    const result = await duplicateAudit({ collection } as unknown as Db, 'alice');
    expect(find).toHaveBeenCalledWith({ ownerId: 'alice' }, expect.anything());
    expect(aggregate).toHaveBeenCalledWith(
      expect.arrayContaining([{ $match: { ownerId: 'alice' } }]),
      expect.anything(),
    );
    expect(aggregate).toHaveBeenCalledWith(
      expect.arrayContaining([{ $match: { account: { $in: ['private-account'] } } }]),
      expect.anything(),
    );
    expect(result.collections.map((r) => r.index)).toEqual(['verified', 'missing', 'verified']);
    expect(result.collections[0]).toMatchObject({
      documents: 3,
      duplicateGroups: 1,
      extraDocuments: 1,
    });
    expect(result.duplicatePositionTickets).toBe(1);
    expect(JSON.stringify(result)).not.toContain('private-account');
    expect(JSON.stringify(result)).not.toContain('111');
  });
});
