import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { MongoClient, type Db } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerHybridRoutes, summarySchema } from './routes.js';

const summary = {
  schema: 'ATC-RESEARCH-SUMMARY/1',
  datasetId: 'a'.repeat(64),
  symbol: 'XAUUSD',
  ticks: 3,
  chunks: 1,
  firstTickMs: 1767225600000,
  lastTickMs: 1767225600001,
  reportSha256: 'b'.repeat(64),
  qualification: 'unverified',
};
const path = '/api/v1/hybrid/summaries';

describe('research summary schema', () => {
  it('rejects raw data, excess counts and promotion to qualified', () => {
    expect(summarySchema.safeParse(summary).success).toBe(true);
    for (const item of [
      { ...summary, ticks: 10_000_001 },
      { ...summary, rawTicks: [] },
      { ...summary, qualification: 'qualified' },
      { ...summary, lastTickMs: 1 },
    ]) expect(summarySchema.safeParse(item).success).toBe(false);
  });
});

describe('research summary Mongo receipts', () => {
  const client = new MongoClient(process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27017', {
    serverSelectionTimeoutMS: 3000,
  });
  let db: Db;
  const app = Fastify();
  beforeAll(async () => {
    await client.connect();
    db = client.db('atc_hybrid_test_' + randomUUID().replaceAll('-', ''));
    app.decorateRequest('auth', null);
    app.addHook('onRequest', async (r) => {
      const user = r.headers['x-test-owner'];
      if (typeof user === 'string') r.auth = { mode: 'session', user: { id: user, username: user } };
    });
    registerHybridRoutes(app, db);
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
    if (db) await db.dropDatabase();
    await client.close();
  });
  it('is owner scoped, concurrent-idempotent and refuses conflicting replacement', async () => {
    const push = (user: string, body = summary) => app.inject({
      method: 'POST', url: path, headers: { 'x-test-owner': user }, payload: body,
    });
    const responses = await Promise.all(Array.from({ length: 8 }, () => push('owner-a')));
    expect(responses.every((r) => r.statusCode === 200)).toBe(true);
    expect(responses[0]?.json()).toEqual({ schema: 'ATC-RESEARCH-RECEIPT/1', summary });
    const a = await app.inject({ method: 'GET', url: path, headers: { 'x-test-owner': 'owner-a' } });
    const b = await app.inject({ method: 'GET', url: path, headers: { 'x-test-owner': 'owner-b' } });
    expect(a.json()).toEqual({ summaries: [summary] });
    expect(b.json()).toEqual({ summaries: [] });
    expect((await app.inject({ method: 'GET', url: path })).statusCode).toBe(401);
    expect((await push('owner-a', { ...summary, ticks: 4 })).statusCode).toBe(409);
    expect((await push('owner-b')).statusCode).toBe(200);
    expect(await db.collection('hybrid_research_summaries').countDocuments()).toBe(2);
  });
});
