import type { AnalysisReport } from '@atc/ai-copilot';
import type { Db } from 'mongodb';
import { describe, expect, it, vi } from 'vitest';
import { MongoCopilotAnalysisStore, type CopilotAnalysisDocument } from './store.js';

function document(text = '# Market snapshot\n\nMore detail'): CopilotAnalysisDocument {
  return {
    id: 'analysis-1',
    instrument: 'EUR/USD',
    timeframe: '1h',
    lookback: 80,
    modelPreference: 'auto',
    createdAt: new Date('2026-11-20T12:00:00.000Z'),
    createdAtIso: '2026-11-20T12:00:00.000Z',
    report: {
      report: text,
      input_hash: 'input-hash',
      model: null,
      generated_at: '2026-11-20T12:00:00.000Z',
    } as AnalysisReport,
  };
}

function fixture(documents: CopilotAnalysisDocument[] = []) {
  const cursor = {
    sort: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    toArray: vi.fn().mockResolvedValue(documents),
  };
  const collection = {
    insertOne: vi.fn().mockResolvedValue({ acknowledged: true }),
    find: vi.fn().mockReturnValue(cursor),
  };
  const db = { collection: vi.fn().mockReturnValue(collection) };
  return {
    db,
    collection,
    cursor,
    store: new MongoCopilotAnalysisStore(db as unknown as Db),
  };
}

describe('MongoCopilotAnalysisStore', () => {
  it('writes the complete report to the analysis collection', async () => {
    const { store, db, collection } = fixture();
    const analysis = document();
    await store.save(analysis);
    expect(db.collection).toHaveBeenCalledWith('copilot_analyses');
    expect(collection.insertOne).toHaveBeenCalledWith(analysis);
  });

  it('filters and orders history and excludes full evidence from summaries', async () => {
    const { store, collection, cursor } = fixture([document()]);
    const history = await store.list({ instrument: 'EUR/USD', timeframe: '1h', limit: 5 });
    expect(collection.find).toHaveBeenCalledWith({ instrument: 'EUR/USD', timeframe: '1h' });
    expect(cursor.sort).toHaveBeenCalledWith({ 'report.generated_at': -1 });
    expect(cursor.limit).toHaveBeenCalledWith(5);
    expect(history).toEqual([
      {
        id: 'analysis-1',
        input_hash: 'input-hash',
        generated_at: '2026-11-20T12:00:00.000Z',
        model: null,
        summary: 'Market snapshot',
        instrument: 'EUR/USD',
        timeframe: '1h',
      },
    ]);
  });

  it('loads a bounded recent window for chronological historical evaluation', async () => {
    const records = [document(), document()];
    const { store, collection, cursor } = fixture(records);
    const result = await store.listForEvaluation({
      instrument: 'EUR/USD',
      timeframe: '1h',
      limit: 25,
    });

    expect(collection.find).toHaveBeenCalledWith({ instrument: 'EUR/USD', timeframe: '1h' });
    expect(cursor.sort).toHaveBeenCalledWith({ 'report.generated_at': -1 });
    expect(cursor.limit).toHaveBeenCalledWith(25);
    expect(result).toEqual(records);
  });

  it('bounds long summaries and provides a fallback for blank reports', async () => {
    const { store } = fixture([document('x'.repeat(250)), document('')]);
    const history = await store.list({ instrument: 'EUR/USD', timeframe: '1h', limit: 5 });
    expect(history[0]?.summary).toHaveLength(180);
    expect(history[0]?.summary).toMatch(/\.\.\.$/);
    expect(history[1]?.summary).toBe('Analysis generated');
  });

  it('propagates database failures', async () => {
    const { store, collection } = fixture();
    collection.insertOne.mockRejectedValueOnce(new Error('database down'));
    await expect(store.save(document())).rejects.toThrow('database down');
  });
});
