import type { CalendarFeed } from '@atc/shared';
import { CalendarService } from '@atc/economic-calendar';
import { createEnv } from '@atc/config';
import type { FastifyInstance } from 'fastify';
import type { Db } from 'mongodb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildServer } from '../server.js';
import { ObserverService } from './service.js';
import { readFileSync } from 'node:fs';

const sample = JSON.parse(
  readFileSync(new URL('../../../../mt5/Fixtures/observation.json', import.meta.url), 'utf8'),
);
const env = {
  NODE_ENV: 'test',
  MONGODB_URI: 'mongodb://localhost:27017',
  SESSION_SECRET: 'test-session-secret-at-least-32-characters-long',
  AUTH_MODE: 'session',
  AUTH_USERNAME: 'owner',
  AUTH_PASSWORD_HASH: '$2b$12$' + 'a'.repeat(53),
  ENABLE_SCHEDULER: 'false',
};
const owner = { cookie: 'atc_session=alice; atc_csrf=x', 'x-csrf-token': 'x' };
const prefix = '/api/v1/mt5';
const pairing = { name: 'Gold demo', symbol: sample.symbol };
const open = { nonce: '0123456789abcdef' };
type Row = Record<string, unknown>;

// Model only the single-document predicates used by the Observer store.
function database() {
  const rows: Row[] = [];
  const match = (query: Row) => (row: Row) =>
    Object.entries(query).every(([key, value]) => {
      const actual =
        key === 'last.sequence'
          ? ((row.last as Row | null)?.sequence ?? null)
          : key === 'journal.digest'
            ? (row.journal as Row | undefined)?.digest
            : row[key];
      if (value && typeof value === 'object' && '$ne' in value) return actual !== value.$ne;
      return actual === value;
    });
  const collection = {
    insertOne: vi.fn(async (row: Row) => {
      rows.push(structuredClone(row));
      return { acknowledged: true };
    }),
    findOne: vi.fn(async (q: Row) => structuredClone(rows.find(match(q)) ?? null)),
    find: (q: Row) => ({ toArray: async () => structuredClone(rows.filter(match(q))) }),
    updateOne: vi.fn(async (q: Row, change: { $set: Row; $inc?: Row }) => {
      const row = rows.find(match(q));
      if (!row) return { matchedCount: 0 };
      Object.assign(row, structuredClone(change.$set));
      if (change.$inc) row.generation = Number(row.generation) + 1;
      return { matchedCount: 1 };
    }),
  };
  const bars: Row[] = [];
  const history = {
    find: vi.fn((q: Row) => ({
      sort: ({ openUtc }: { openUtc: number }) => ({
        limit: (limit: number) => ({
          toArray: async () =>
            bars
              .filter(match(q))
              .sort((a, b) => openUtc * (Number(a.openUtc) - Number(b.openUtc)))
              .slice(0, limit),
        }),
      }),
    })),
  };
  const books = new Map<string, Row>();
  const challenges = {
    findOne: async ({ _id }: { _id: string }) => books.get(_id),
    replaceOne: async (
      { _id, revision }: { _id: string; revision: number },
      row: Row,
      { upsert }: { upsert: boolean },
    ) => {
      if (books.has(_id) && upsert) throw { code: 11000 };
      if (!upsert && books.get(_id)?.revision !== revision) return { matchedCount: 0 };
      books.set(_id, row);
      return { matchedCount: 1 };
    },
  };
  const approvals = new Map<string, Row>();
  const shadow = {
    findOne: async ({ _id, ownerId }: { _id: string; ownerId: string }) => {
      const book = approvals.get(_id);
      return book?.ownerId === ownerId ? structuredClone(book) : null;
    },
    replaceOne: async (
      { _id, ownerId, revision }: { _id: string; ownerId: string; revision: number },
      row: Row,
      { upsert }: { upsert: boolean },
    ) => {
      const book = approvals.get(_id);
      if (upsert && book) throw { code: 11000 };
      if (upsert) {
        approvals.set(_id, structuredClone(row));
        return { matchedCount: 0, upsertedCount: 1 };
      }
      if (book?.ownerId !== ownerId || book?.revision !== revision)
        return { matchedCount: 0, upsertedCount: 0 };
      approvals.set(_id, structuredClone(row));
      return { matchedCount: 1, upsertedCount: 0 };
    },
  };
  const db = {
    collection: (name: string) =>
      name === 'mt5_shadow_approvals' || name === 'mt5_shadow_governance'
        ? shadow
        : name === 'mt5_challenges'
          ? challenges
          : name === 'mt5_devices'
            ? collection
            : name === 'mt5_candles'
              ? history
              : name === 'mt5_deals'
                ? { find: () => ({ limit: () => ({ toArray: async () => [] }) }) }
                : {},
  } as unknown as Db;
  return { db, collection, rows, bars, history };
}

let app: FastifyInstance;
afterEach(async () => {
  vi.restoreAllMocks();
  await app?.close();
});
async function setup(enabled = true) {
  const store = database();
  app = await buildServer({
    env: createEnv({ ...env, MT5_OBSERVER_ENABLED: String(enabled) }),
    db: { db: store.db, ping: async () => true },
    logger: false,
  });
  await app.ready();
  vi.spyOn(app.sessionService!, 'resolve').mockImplementation(async (token: string) => ({
    mode: 'session',
    user: { id: token, username: token },
  }));
  return store;
}
function post(path: string, headers: Record<string, string>, payload: object = {}) {
  return app.inject({ method: 'POST', url: prefix + path, headers, payload });
}
async function paired() {
  const store = await setup();
  const result = await post('/devices', owner, pairing);
  expect(result.statusCode).toBe(201);
  expect(result.headers['cache-control']).toBe('no-store');
  const { id, credential } = result.json();
  const device = { authorization: 'Bearer ' + credential };
  const path = '/devices/' + id;
  const status = () => app.inject({ url: prefix + path + '/status', headers: owner });
  return { ...store, id, device, path, status };
}
async function streaming() {
  const p = await paired();
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(sample.observedAtUtc));
  const opened = await post('/streams', p.device, open);
  expect(opened.statusCode, opened.body).toBe(200);
  const payload = { ...sample, ...opened.json(), sequence: 1 };
  const send = (changes: Row = {}) => post('/snapshots', p.device, { ...payload, ...changes });
  return { ...p, payload, send };
}

describe('MT5 session and device boundary', () => {
  it('defaults off and requires session mode', async () => {
    expect(createEnv(env).MT5_OBSERVER_ENABLED).toBe(false);
    expect(() =>
      createEnv({ ...env, AUTH_MODE: 'disabled', MT5_OBSERVER_ENABLED: 'true' }),
    ).toThrow(/MT5 Observer/);
    await setup(false);
    expect((await post('/devices', owner, pairing)).statusCode).toBe(404);
  });
  it('isolates the challenge by session and rejects stale, duplicate or oversized submissions', async () => {
    const { device } = await paired();
    expect(
      (await app.inject({ url: prefix + '/duplicate-audit', headers: device })).statusCode,
    ).toBe(401);
    const route = '/challenge';
    const url = prefix + route;
    const t = {
      ticket: '123',
      strategy: 'cup',
      netR: -1,
      risk: true,
      news: true,
      setup: false,
      note: '',
    };
    const book = { revision: 0, trades: [t] };
    expect((await app.inject({ url: prefix + '/notifications', headers: device })).statusCode).toBe(
      401,
    );
    expect((await post(route, device, book)).statusCode).toBe(401);
    expect((await post(route, owner, { revision: 0, trades: [t, t] })).statusCode).toBe(400);
    expect(
      (
        await post(route, owner, {
          revision: 0,
          trades: Array.from({ length: 31 }, (_, i) => ({ ...t, ticket: String(i + 1) })),
        })
      ).statusCode,
    ).toBe(400);
    expect((await post(route, owner, book)).statusCode).toBe(200);
    expect((await post(route, owner, book)).statusCode).toBe(409);
    expect((await app.inject({ url, headers: owner })).body).toContain('cup');
    expect((await app.inject({ url, headers: { cookie: 'atc_session=bob' } })).body).not.toContain(
      'cup',
    );
    expect((await post(route, owner, { revision: 1, trades: [] })).statusCode).toBe(200);
    expect((await post(route, owner, { revision: 1, trades: [t] })).statusCode).toBe(409);
  });
  it('denies device credentials access to owner automation and alerts', async () => {
    const { device, path } = await paired();
    for (const route of ['/inbox', '/health', '/push', path + '/reviews', path + '/trades']) {
      expect((await app.inject({ url: prefix + route, headers: device })).statusCode).toBe(401);
    }
    for (const route of [
      '/inbox/read',
      '/push',
      '/push/options',
      '/push/remove',
      '/push/test',
      path + '/reviews',
    ]) {
      expect((await post(route, device)).statusCode).toBe(401);
      expect((await post(route, { cookie: owner.cookie })).statusCode).toBe(403);
    }
    expect(
      (await post('/push/options', owner, { from: '25:00', to: '00:00', categories: [] }))
        .statusCode,
    ).toBe(400);
  });
  it('restricts setup alerts and replay to the owner session', async () => {
    const { device, path } = await paired();
    const diagnostics = prefix + path + '/governance-diagnostics';
    expect((await app.inject({ url: diagnostics, headers: device })).statusCode).toBe(401);
    expect(
      (await app.inject({ url: diagnostics, headers: { cookie: 'atc_session=bob' } })).statusCode,
    ).toBe(404);
    const route = path + '/atc-001';
    const url = prefix + route + '/alerts';
    const other = { ...owner, cookie: 'atc_session=bob; atc_csrf=x' };
    expect((await app.inject({ url, headers: device })).statusCode).toBe(401);
    expect((await app.inject({ url, headers: other })).statusCode).toBe(404);
    expect((await post(route, device, { extraCost: 0 })).statusCode).toBe(401);
    expect((await post(route, owner, { extraCost: -1 })).statusCode).toBe(400);
    expect((await post(route, other, { extraCost: 0 })).statusCode).toBe(404);
    expect((await post(route, owner, { extraCost: 0 })).statusCode).toBe(503);
  });
  it('keeps journal writes device-only and reads owner-only', async () => {
    const { device, path } = await paired();
    expect((await post('/journal', owner)).statusCode).toBe(401);
    expect((await post('/journal', device)).statusCode).toBe(400);
    const url = prefix + path + '/journal';
    expect((await app.inject({ url, headers: device })).statusCode).toBe(401);
    expect((await app.inject({ url, headers: { cookie: 'atc_session=bob' } })).statusCode).toBe(
      404,
    );
    expect((await app.inject({ url, headers: owner })).json()).toEqual({ snapshot: null });
  });
  it('enforces owner, CSRF, and write-only credentials', async () => {
    const { device, path, rows } = await paired();
    expect((await post('/devices', { cookie: owner.cookie }, pairing)).statusCode).toBe(403);
    expect((await post('/streams', owner, open)).statusCode).toBe(401);
    expect((await post('/streams', { ...owner, ...device }, open)).statusCode).toBe(401);
    expect((await post('/snapshots', {})).statusCode).toBe(401);
    for (const url of [prefix + '/devices', '/api/v1/tasks', prefix + path + '/status']) {
      expect((await app.inject({ url, headers: device })).statusCode).toBe(401);
    }
    const stranger = { ...owner, cookie: 'atc_session=bob; atc_csrf=x' };
    expect((await post(path + '/rotate', stranger)).statusCode).toBe(404);
    expect(
      (await app.inject({ url: prefix + path + '/status', headers: stranger })).statusCode,
    ).toBe(404);
    const listed = await app.inject({ url: prefix + '/devices', headers: owner });
    expect(listed.json()[0].state).toBe('awaiting');
    expect(listed.body).not.toMatch(/credential|verifier|ownerId/);
    expect(JSON.stringify(rows)).not.toContain(device.authorization.split('.')[1]);
  });
  it('rotates and revokes immediately including a write already authenticated', async () => {
    const { device, path, db, payload } = await streaming();
    const service = new ObserverService(db);
    const pending = await service.authenticate(device.authorization);
    const rotated = await post(path + '/rotate', owner);
    await expect(service.accept(pending, payload)).rejects.toMatchObject({ statusCode: 409 });
    expect((await post('/streams', device, open)).statusCode).toBe(401);
    const next = { authorization: 'Bearer ' + rotated.json().credential };
    expect((await post('/streams', next, open)).statusCode).toBe(200);
    expect((await post('/snapshots', next, payload)).statusCode).toBe(409);
    expect((await post(path + '/revoke', owner)).statusCode).toBe(200);
    expect((await post('/streams', next, open)).statusCode).toBe(401);
  });
  it('bounds device traffic separately from IP limits', async () => {
    const { device } = await paired();
    for (let i = 0; i < 60; i++)
      expect((await post('/streams', device, open)).statusCode).toBe(200);
    expect((await post('/streams', device, open)).statusCode).toBe(429);
  });
});

describe('MT5 ingestion', () => {
  it('fences old streams and does not bump liveness on replay', async () => {
    const { send, payload, device, status } = await streaming();
    expect((await post('/streams', device, open)).json().streamId).toBe(payload.streamId);
    const other = { nonce: 'abcdef0123456789' };
    expect((await post('/streams', device, other)).statusCode).toBe(409);
    expect((await send()).json().duplicate).toBe(false);
    vi.mocked(Date.now).mockReturnValue(Date.now() + 61000);
    expect((await send()).json().duplicate).toBe(true);
    expect((await status()).json().state).toBe('offline');
    expect((await post('/streams', device, other)).json().generation).toBe(2);
    expect((await send()).statusCode).toBe(409);
  });
  it('retains the last quote across heartbeats and tracks its age separately', async () => {
    const { send, status } = await streaming();
    await send();
    expect((await status()).json()).toMatchObject({
      state: 'connected',
      quoteState: 'fresh',
      quote: { spreadPoints: '25' },
      quoteAgeMs: 500,
    });
    vi.mocked(Date.now).mockReturnValue(Date.now() + 16000);
    await send({ sequence: 2, tick: undefined, observedAtUtc: new Date(Date.now()).toISOString() });
    expect((await status()).json()).toMatchObject({
      ageMs: 0,
      quoteState: 'stale',
      quoteAgeMs: 16500,
    });
    await send({
      sequence: 3,
      tick: undefined,
      terminalConnected: false,
      observedAtUtc: new Date(Date.now()).toISOString(),
    });
    expect((await status()).json().state).toBe('disconnected');
  });
  it('rejects bad payloads, symbol changes, clock skew and older quotes', async () => {
    const { send, status } = await streaming();
    expect((await send({ accountMode: 'real' })).statusCode).toBe(400);
    expect((await send({ symbol: 'EURUSD' })).statusCode).toBe(403);
    expect((await send({ padding: 'x'.repeat(17000) })).statusCode).toBe(413);
    expect((await send({ observedAtUtc: '2021-01-01T00:00:00Z' })).statusCode).toBe(400);
    expect((await send({ sequence: 2 })).statusCode).toBe(200);
    expect((await send()).statusCode).toBe(409);
    expect((await send({ sequence: 2, eaVersion: '0.2.0' })).statusCode).toBe(409);
    expect(
      (
        await send({
          sequence: 3,
          tick: { ...sample.tick, brokerTimeRaw: '2026-12-22T10:14:00.000' },
        })
      ).statusCode,
    ).toBe(409);
    expect((await status()).json().quoteAgeMs).toBe(500);
  });
  it('returns 503 without a receipt or error details on failed persistence', async () => {
    const { collection, send, status } = await streaming();
    collection.updateOne.mockRejectedValueOnce(new Error('secret'));
    const result = await send();
    expect(result.statusCode).toBe(503);
    expect(result.body).not.toContain('secret');
    expect((await status()).json().state).toBe('awaiting');
  });
});

it('does not classify an unknown broker offset as fresh', async () => {
  const { send, status } = await streaming();
  expect((await send({ tick: { ...sample.tick, utcOffsetMinutes: null } })).statusCode).toBe(200);
  expect((await status()).json()).toMatchObject({ quoteAgeMs: null, quoteState: 'unverified' });
});

it('guards against two writers that read the same watermark', async () => {
  const { db, device, payload, status } = await streaming();
  const service = new ObserverService(db);
  const first = await service.authenticate(device.authorization);
  const second = await service.authenticate(device.authorization);
  await service.accept(second, { ...payload, sequence: 2 });
  await expect(service.accept(first, payload)).rejects.toMatchObject({ statusCode: 409 });
  expect((await status()).json().quote.spreadPoints).toBe('25');
});

it('binds compact MT5 receipts to the committed stream, generation and sequence', async () => {
  const { device, collection } = await paired();
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(sample.observedAtUtc));
  const headers = { ...device, 'x-atc-receipt': 'v1' };
  const response = await post('/streams', headers, open);
  expect(response.headers['content-type']).toContain('text/plain');
  const stream = (await post('/streams', device, open)).json();
  expect(response.body).toBe('ATC1 STREAM ' + stream.streamId + ' ' + stream.generation);
  const frame = { ...sample, ...stream, sequence: 17 };
  const ack = 'ATC1 ACK ' + stream.streamId + ' ' + stream.generation + ' 17';
  for (let i = 0; i < 2; i++) expect((await post('/snapshots', headers, frame)).body).toBe(ack);
  expect((await post('/snapshots', device, frame)).json().duplicate).toBe(true);
  collection.updateOne.mockRejectedValueOnce(new Error('storage unavailable'));
  const failure = await post('/snapshots', headers, { ...frame, sequence: 18 });
  expect(failure.statusCode).toBe(503);
  expect(failure.body).not.toContain('ATC1 ACK');
});

it('publishes changed specs and clears them when omitted by the next snapshot', async () => {
  const { send, status } = await streaming();
  const broker = {
    baseCurrency: 'XAU',
    profitCurrency: 'USD',
    marginCurrency: 'USD',
    accountCurrency: 'USD',
    tickSize: '0.01000000',
    tickValueLoss: '1.000000000000',
    tickValueProfit: '1.000000000000',
    volumeMin: '0.01000000',
    volumeStep: '0.01000000',
    volumeMax: '50.00000000',
    contractSize: '100.00000000',
    stopsLevel: 10,
    freezeLevel: 5,
  };
  expect((await send({ broker })).statusCode).toBe(200);
  expect((await status()).json().broker).toEqual(broker);
  expect((await send({ broker: { ...broker, volumeMin: '0' }, sequence: 2 })).statusCode).toBe(400);
  expect((await send({ broker: { ...broker, stopsLevel: 50 }, sequence: 2 })).statusCode).toBe(200);
  expect((await status()).json().broker.stopsLevel).toBe(50);
  await send({ sequence: 3, tick: undefined });
  expect((await status()).json().broker).toBeNull();
});

it('limits history checkpoints to the paired device and reads to the owner', async () => {
  const { device, payload, path } = await streaming();
  const batch = {
    version: 1,
    symbol: sample.symbol,
    streamId: payload.streamId,
    generation: payload.generation,
    timeframe: 'M5',
    basis: 'bid',
    digits: 2,
    offsetMinutes: 120,
    revision: 0,
    bars: [],
  };
  const send = (extra: Row = {}) =>
    post('/candles', { ...device, 'x-atc-receipt': 'v1' }, { ...batch, ...extra });
  expect((await send()).body).toBe(
    'ATC1 BARS ' + payload.streamId + ' ' + payload.generation + ' M5 0 0',
  );
  expect((await send({ symbol: 'EURUSD' })).statusCode).toBe(403);
  expect((await send({ generation: 20 })).statusCode).toBe(409);
  expect((await send({ timeframe: 'D1' })).statusCode).toBe(400);
  expect((await post('/candles', owner, batch)).statusCode).toBe(401);
  const url = prefix + path + '/candles?timeframe=M5';
  expect((await app.inject({ url, headers: device })).statusCode).toBe(401);
  expect((await app.inject({ url, headers: { cookie: 'atc_session=bob' } })).statusCode).toBe(404);
  expect((await app.inject({ url: url + '&limit=999', headers: owner })).statusCode).toBe(400);
});

describe('MT5 research source', () => {
  it('restricts access and fails closed without active history', async () => {
    const { path, device, send, history } = await streaming();
    const url = prefix + path + '/research?timeframe=M1';
    const get = (headers: Record<string, string>) => app.inject({ url, headers });
    expect((await get(device)).statusCode).toBe(401);
    expect((await get({ cookie: 'atc_session=bob' })).statusCode).toBe(404);
    expect((await app.inject({ url: url + '&limit=501', headers: owner })).statusCode).toBe(400);
    expect((await get(owner)).statusCode).toBe(503);
    await send();
    expect((await get(owner)).statusCode).toBe(503);
    expect(history.find).not.toHaveBeenCalled();
  });
  it('scopes latest bars, aligns indicators, reports gaps and rejects offline feeds', async () => {
    const { path, id, bars, rows, send, collection } = await streaming();
    await send();
    const through = Math.floor(Date.now() / 60000) * 60 - 60;
    const progress = { through, basis: 'bid', revision: 1 };
    rows[0]!.history = { M1: progress };
    const bar = {
      ownerId: 'alice',
      deviceId: id,
      timeframe: 'M1',
      symbol: sample.symbol,
      basis: 'bid',
      digits: 2,
      revision: 1,
      open: '3000.00',
      high: '3002.00',
      low: '2999.00',
      close: '3001.00',
      tickVolume: '230',
    };
    for (let i = 0; i < 110; i++) if (i !== 1) bars.push({ ...bar, openUtc: through - i * 60 });
    for (const extra of [
      { ownerId: 'bob' },
      { deviceId: 'other' },
      { symbol: 'GC=F' },
      { timeframe: 'H1' },
    ])
      bars.push({ ...bar, ...extra, openUtc: through - 60 });
    const get = () =>
      app.inject({ url: prefix + path + '/research?timeframe=M1&limit=100', headers: owner });
    const res = await get();
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const { series, datasetId, analysis } = res.json();
    expect(series).toMatchObject({
      provider: { id: 'mt5' },
      proxy: false,
      timeframe: '1m',
      gaps: [{ missing: 1, expected: false }],
    });
    expect(series.candles).toHaveLength(100);
    expect(series.candles[0].time).toBe((through - 6000) * 1000);
    expect(analysis.current_candle.timestamp).toBe(through * 1000);
    expect(analysis.indicators.sma_50).toHaveLength(100);
    expect((await get()).json().datasetId).toBe(datasetId);
    progress.revision++;
    expect((await get()).json().datasetId).not.toBe(datasetId);
    const before = structuredClone(rows[0]!);
    await send({ terminalConnected: false, tick: undefined, sequence: 2 });
    collection.findOne.mockResolvedValueOnce(before);
    expect((await get()).statusCode).toBe(503);
    expect((await get()).statusCode).toBe(503);
  });
});

describe('MT5 shadow review approval', () => {
  const approval = { action: 'approve', revision: 0, confirmation: 'SHADOW REVIEW ONLY' };
  it('isolates approvals by owner and rejects credentials, CSRF or an execution grant', async () => {
    const { path, device, send } = await streaming();
    await send();
    const route = path + '/execution-control';
    const other = { ...owner, cookie: 'atc_session=bob; atc_csrf=x' };
    const get = (headers: Record<string, string> = owner) =>
      app.inject({ url: prefix + route, headers });
    expect((await get(device)).statusCode).toBe(401);
    expect((await get(other)).statusCode).toBe(404);
    expect((await post(route, device, approval)).statusCode).toBe(401);
    expect((await post(route, other, approval)).statusCode).toBe(404);
    expect((await post(route, { cookie: owner.cookie }, approval)).statusCode).toBe(403);
    expect((await post(route, owner, { ...approval, executionAllowed: true })).statusCode).toBe(
      400,
    );
    expect((await post(route, owner, { ...approval, confirmation: 'LIVE' })).statusCode).toBe(400);
    const res = await get();
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toMatchObject({
      approvalState: 'none',
      canApprove: true,
      executionAllowed: false,
      remoteActivation: false,
      researchQualified: false,
      localExecutorVerified: false,
      revision: 0,
    });
    expect(res.body).not.toMatch(/credential|verifier|ownerId/);
  });
  it('applies optimistic concurrency, expires after 24 hours and keeps revocation possible offline', async () => {
    const { path, send } = await streaming();
    await send();
    const route = path + '/execution-control';
    const read = () => app.inject({ url: prefix + route, headers: owner });
    const [a, b] = await Promise.all([post(route, owner, approval), post(route, owner, approval)]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
    const approved = (await read()).json();
    expect(approved).toMatchObject({
      approvalState: 'approved',
      revision: 1,
      executionAllowed: false,
    });
    expect(
      Date.parse(approved.lastDecision.expiresAtUtc) - Date.parse(approved.lastDecision.atUtc),
    ).toBe(86400000);
    vi.mocked(Date.now).mockReturnValue(Date.now() + 16000);
    expect((await read()).json()).toMatchObject({
      approvalState: 'unavailable',
      canApprove: false,
    });
    vi.mocked(Date.now).mockReturnValue(Date.now() + 86400000);
    expect((await read()).json()).toMatchObject({ approvalState: 'expired', canApprove: false });
    expect((await post(route, owner, { ...approval, revision: 1 })).statusCode).toBe(409);
    expect((await post(route, owner, { action: 'revoke', revision: 1 })).json()).toMatchObject({
      approvalState: 'revoked',
      revision: 2,
      executionAllowed: false,
    });
    expect((await read()).json().history.map((d: { action: string }) => d.action)).toEqual([
      'approve',
      'revoke',
    ]);
  });
  it('fences an old approval after credential rotation and refuses approval without a fresh observer', async () => {
    const { path, send } = await streaming();
    const route = path + '/execution-control';
    expect((await post(route, owner, approval)).statusCode).toBe(409);
    await send();
    expect((await post(route, owner, approval)).statusCode).toBe(200);
    expect((await post(path + '/rotate', owner)).statusCode).toBe(200);
    const result = await app.inject({ url: prefix + route, headers: owner });
    expect(result.json()).toMatchObject({
      approvalState: 'invalidated',
      canApprove: false,
      executionAllowed: false,
    });
    expect((await post(route, owner, { ...approval, revision: 1 })).statusCode).toBe(409);
  });
  it('invalidates a review when the Observer replaces its stream', async () => {
    const { path, device, send } = await streaming();
    await send();
    const route = path + '/execution-control';
    expect((await post(route, owner, approval)).statusCode).toBe(200);
    vi.mocked(Date.now).mockReturnValue(Date.now() + 61000);
    expect((await post('/streams', device, { nonce: 'abcdef0123456789' })).statusCode).toBe(200);
    expect((await app.inject({ url: prefix + route, headers: owner })).json()).toMatchObject({
      approvalState: 'invalidated',
      canApprove: false,
      executionAllowed: false,
    });
  });
});

describe('MT5 account-bound shadow risk', () => {
  const broker = {
    baseCurrency: 'XAU',
    profitCurrency: 'USD',
    marginCurrency: 'USD',
    accountCurrency: 'USD',
    contractSize: '100',
    tickSize: '0.01',
    tickValueLoss: '1',
    tickValueProfit: '0.9',
    volumeMin: '0.01',
    volumeMax: '50',
    volumeStep: '0.01',
    stopsLevel: 10,
    freezeLevel: 5,
  };
  const assumptions = {
    riskPct: '1',
    stopPrice: '2998.35',
    roundTripCostsPerLot: '7',
    adverseSlippageTicks: '2',
  };
  async function ready() {
    const p = await streaming();
    expect((await p.send({ broker })).statusCode).toBe(200);
    const journal = {
      generation: p.payload.generation,
      received: new Date(Date.now()).toISOString(),
      snapshot: {
        observedAtUtc: new Date(Date.now()).toISOString(),
        currency: 'USD',
        balance: '1000.00000000',
        equity: '950.00000000',
        margin: '0.00000000',
        freeMargin: '950.00000000',
        positions: [],
      },
    };
    const row = p.rows[0];
    if (!row) throw new Error('Expected device row');
    row.journal = journal;
    return { ...p, row, journal, route: p.path + '/shadow-risk' };
  }
  it('persists governance limits by account, rejects forged requests and retains lock after stream change', async () => {
    vi.spyOn(CalendarService.prototype, 'getCalendar').mockRejectedValue(
      new Error('feed unavailable'),
    );
    const { path, row, journal, device } = await ready();
    const route = path + '/governance';
    const read = () => post(route, owner);
    const key = 'a'.repeat(64);
    const snapshot = { ...journal.snapshot, through: 0, total: 0 };
    row.journal = { ...journal, key, digest: 'b'.repeat(64), snapshot };
    const first = await read();
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toMatchObject({
      executionAllowed: false,
      locks: [],
      evidence: { dailyObservedLossPct: '0.00', consecutiveLosses: 0 },
    });
    expect(first.json().blocks).toContain('calendar-unavailable');
    const now = Date.now() + 1000;
    vi.mocked(Date.now).mockReturnValue(now);
    row.journal = {
      ...journal,
      key,
      digest: 'c'.repeat(64),
      received: new Date(now).toISOString(),
      snapshot: { ...snapshot, equity: '900.00000000', observedAtUtc: new Date(now).toISOString() },
    };
    const locked = await read();
    expect(locked.json().locks).toEqual(['daily-observed-loss', 'observed-drawdown']);
    expect((await read()).json().locks).toEqual(locked.json().locks);
    row.generation = Number(row.generation) + 1;
    expect((await read()).json()).toMatchObject({ locks: locked.json().locks, evidence: null });
    expect((await post(route, device)).statusCode).toBe(401);
    expect((await post(route, { cookie: owner.cookie })).statusCode).toBe(403);
    expect(
      (await post(route, { ...owner, cookie: 'atc_session=bob; atc_csrf=x' })).statusCode,
    ).toBe(404);
    expect((await post(route, owner, { equity: '99999', clear: true })).statusCode).toBe(400);
  });
  it('blocks high impact USD news, exposure and an incomplete journal ledger', async () => {
    const { path, row, journal } = await ready();
    const now = Date.now();
    const feed = {
      weekStart: '2026-12-20T00:00:00Z',
      weekEnd: '2026-12-27T00:00:00Z',
      fetchedAt: new Date(now).toISOString(),
      skippedCount: 0,
      error: null,
      events: [{ scheduledAt: new Date(now).toISOString(), currency: 'USD', impact: 'high' }],
    } as CalendarFeed;
    vi.spyOn(CalendarService.prototype, 'getCalendar').mockResolvedValue(feed);
    row.journal = {
      ...journal,
      key: 'd'.repeat(64),
      digest: 'e'.repeat(64),
      snapshot: { ...journal.snapshot, margin: '1.00000000', through: 0, total: 1 },
    };
    const result = await post(path + '/governance', owner);
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json().blocks).toEqual(
      expect.arrayContaining([
        'usd-news',
        'exposure-present',
        'ledger-unavailable',
        'pending-orders-unverified',
      ]),
    );
    expect(result.json().evidence).toMatchObject({ consecutiveLosses: null, reservedMargin: true });
  });
  it('reports current exposure evidence read-only without claiming protection or reconciliation', async () => {
    const { path, row, journal, collection, device } = await ready();
    const url = prefix + path + '/protection';
    const before = collection.updateOne.mock.calls.length;
    const read = () => app.inject({ method: 'GET', url, headers: owner });
    const result = await read();
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json()).toMatchObject({
      executionAllowed: false,
      brokerProtectionVerified: false,
      pendingOrdersVerified: false,
      shadowReconciled: false,
      evidence: { kind: 'reported', positionCount: 0, reservedMargin: false },
    });
    row.journal = { ...journal, snapshot: { ...journal.snapshot, margin: '1.00000000' } };
    expect((await read()).json().evidence).toMatchObject({
      kind: 'reported',
      reservedMargin: true,
    });
    row.journal = { ...journal, generation: journal.generation + 1 };
    expect((await read()).json().evidence).toEqual({
      kind: 'unavailable',
      reason: 'journal-unavailable',
    });
    row.journal = journal;
    vi.mocked(Date.now).mockReturnValue(Date.now() + 16000);
    expect((await read()).json().evidence).toEqual({
      kind: 'unavailable',
      reason: 'observer-unavailable',
    });
    expect(collection.updateOne.mock.calls.length).toBe(before);
    expect((await app.inject({ method: 'GET', url, headers: device })).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          method: 'GET',
          url,
          headers: { ...owner, cookie: 'atc_session=bob; atc_csrf=x' },
        })
      ).statusCode,
    ).toBe(404);
  });
  it('uses account snapshot server-side, returns no order authority and does not write', async () => {
    const { route, collection, device } = await ready();
    const before = collection.updateOne.mock.calls.length;
    const res = await post(route, owner, assumptions);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toMatchObject({
      side: 'long',
      executionAllowed: false,
      marginVerified: false,
      costsVerified: false,
      pendingOrdersVerified: false,
      dailyLossVerified: false,
      result: { kind: 'estimate', capital: '950', lots: '0.04', loss: '8.36' },
    });
    expect(collection.updateOne.mock.calls.length).toBe(before);
    expect((await post(route, device, assumptions)).statusCode).toBe(401);
    expect(
      (await post(route, { ...owner, cookie: 'atc_session=bob; atc_csrf=x' }, assumptions))
        .statusCode,
    ).toBe(404);
    expect((await post(route, { cookie: owner.cookie }, assumptions)).statusCode).toBe(403);
    expect((await post(route, owner, { ...assumptions, equity: '100000' })).statusCode).toBe(400);
    expect((await post(route, owner, { ...assumptions, riskPct: 'bad' })).statusCode).toBe(400);
  });
  it('fails closed on missing, stale or foreign generation account snapshot', async () => {
    const { route, row, journal } = await ready();
    row.journal = undefined;
    expect((await post(route, owner, assumptions)).json().result).toMatchObject({
      code: 'journal-unavailable',
    });
    row.journal = { ...journal, generation: journal.generation + 1 };
    expect((await post(route, owner, assumptions)).json().result).toMatchObject({
      code: 'journal-unavailable',
    });
    row.journal = { ...journal, received: new Date(Date.now() - 61000).toISOString() };
    expect((await post(route, owner, assumptions)).json().result).toMatchObject({
      code: 'journal-unavailable',
    });
    row.journal = journal;
    vi.mocked(Date.now).mockReturnValue(Date.now() + 16000);
    expect((await post(route, owner, assumptions)).json().result).toMatchObject({
      code: 'quote-unavailable',
    });
  });
  it('blocks mismatched currency, exposure and revoked devices', async () => {
    const { route, row, journal, path } = await ready();
    row.journal = { ...journal, snapshot: { ...journal.snapshot, currency: 'EUR' } };
    expect((await post(route, owner, assumptions)).json().result).toMatchObject({
      code: 'currency-mismatch',
    });
    row.journal = { ...journal, snapshot: { ...journal.snapshot, margin: '1.00000000' } };
    expect((await post(route, owner, assumptions)).json().result).toMatchObject({
      code: 'existing-exposure',
    });
    await post(path + '/revoke', owner);
    expect((await post(route, owner, assumptions)).json().result).toMatchObject({
      code: 'quote-unavailable',
    });
  });
});
