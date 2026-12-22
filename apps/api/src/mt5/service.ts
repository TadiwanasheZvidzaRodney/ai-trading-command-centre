import { mt5SpreadPoints, type Mt5Snapshot } from '@atc/shared';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { Db } from 'mongodb';
import { generateSessionToken, hashToken } from '../auth/session.js';
import {
  AppError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from '../errors.js';

import { progress, type Checkpoint } from './history.js';
import type { Mt5Frame } from '@atc/shared';

export interface Device {
  history?: Partial<Record<Mt5Frame, Checkpoint>>;
  _id: string;
  ownerId: string;
  name: string;
  symbol: string;
  verifier: string | null;
  generation: number;
  stream: { id: string; nonce: string; opened: number } | null;
  last: {
    broker?: Mt5Snapshot['broker'] | null;
    sequence: number;
    digest: string;
    received: number;
    observed: number;
    connected: boolean;
    version: string;
  } | null;
  quote: {
    tick: NonNullable<Mt5Snapshot['tick']>;
    time: number | null;
    spreadPoints: string;
    digits: number;
    point: string;
  } | null;
}

const conflict = () =>
  new AppError(409, 'MT5_CONFLICT', 'Stream or observation is no longer current');
const unavailable = () => new AppError(503, 'MT5_UNAVAILABLE', 'Observer storage unavailable');

async function storage<T>(op: () => Promise<T>) {
  try {
    return await op();
  } catch {
    throw unavailable();
  }
}

function status(d: Device, now: number) {
  const ageMs = d.last ? Math.max(0, now - d.last.received) : null;
  const quoteAgeMs = !d.quote || d.quote.time === null ? null : now - d.quote.time;
  const state = !d.verifier
    ? 'revoked'
    : ageMs === null
      ? 'awaiting'
      : ageMs >= 60000
        ? 'offline'
        : ageMs >= 30000
          ? 'delayed'
          : !d.last?.connected
            ? 'disconnected'
            : 'connected';
  return {
    id: d._id,
    name: d.name,
    symbol: d.symbol,
    instrument: 'XAU/USD',
    accountMode: 'demo',
    state,
    receivedAtUtc: d.last ? new Date(d.last.received).toISOString() : null,
    eaVersion: d.last?.version ?? null,
    ageMs,
    quoteAgeMs,
    quote: d.quote,
    history: progress(d),
    broker: d.last?.broker ?? null,
    quoteState: !d.quote
      ? 'absent'
      : quoteAgeMs === null || quoteAgeMs < 0
        ? 'unverified'
        : state !== 'connected' || quoteAgeMs > 15000
          ? 'stale'
          : 'fresh',
  };
}

export class ObserverService {
  private readonly devices;
  constructor(
    db: Db,
    private readonly clock: () => number = () => Date.now(),
  ) {
    this.devices = db.collection<Device>('mt5_devices');
  }

  async pair(ownerId: string, options: { name: string; symbol: string }) {
    const id = randomUUID();
    const token = generateSessionToken();
    const result = await storage(() =>
      this.devices.insertOne({
        _id: id,
        ownerId,
        ...options,
        verifier: hashToken(token),
        generation: 0,
        stream: null,
        last: null,
        quote: null,
      }),
    );
    if (!result.acknowledged) throw unavailable();
    return { id, credential: id + '.' + token };
  }

  async list(ownerId: string) {
    const rows = await storage(() => this.devices.find({ ownerId }).toArray());
    const now = this.clock();
    return rows.map((d) => status(d, now));
  }

  async read(ownerId: string, id: string) {
    const d = await storage(() => this.devices.findOne({ _id: id, ownerId }));
    if (!d) throw new NotFoundError();
    return status(d, this.clock());
  }

  async change(ownerId: string, id: string, rotate: boolean) {
    const token = rotate ? generateSessionToken() : null;
    const result = await storage(() =>
      this.devices.updateOne(
        { _id: id, ownerId, verifier: { $ne: null } },
        {
          $set: {
            verifier: token ? hashToken(token) : null,
            stream: null,
            last: null,
            quote: null,
          },
          $inc: { generation: 1 },
        },
      ),
    );
    if (!result.matchedCount) throw new NotFoundError();
    return token ? { id, credential: id + '.' + token } : { id, revoked: true };
  }

  async authenticate(header?: string) {
    const match = /^Bearer ([0-9a-f-]{36})\.([\w-]{43})$/.exec(header ?? '');
    if (!match) throw new UnauthorizedError();
    const d = await storage(() => this.devices.findOne({ _id: match[1]! }));
    if (
      !d?.verifier ||
      !timingSafeEqual(Buffer.from(d.verifier), Buffer.from(hashToken(match[2]!)))
    )
      throw new UnauthorizedError();
    return d;
  }

  // Every mutation compares the authenticated credential and stream watermark
  // in the same MongoDB write. Rotation fences already authenticated requests.
  private async commit(
    d: Device,
    changes: Partial<Pick<Device, 'generation' | 'stream' | 'last' | 'quote'>>,
  ) {
    const result = await storage(() =>
      this.devices.updateOne(
        {
          _id: d._id,
          verifier: d.verifier,
          generation: d.generation,
          'last.sequence': d.last?.sequence ?? null,
        },
        { $set: changes },
      ),
    );
    if (!result.matchedCount) throw conflict();
  }

  async open(d: Device, nonce: string) {
    if (d.stream?.nonce === nonce) return { streamId: d.stream.id, generation: d.generation };
    const now = this.clock();
    if (d.stream && now - (d.last?.received ?? d.stream.opened) < 60000) throw conflict();
    const stream = { id: randomUUID(), nonce, opened: now };
    const generation = d.generation + 1;
    await this.commit(d, { generation, stream, last: null, quote: null });
    return { streamId: stream.id, generation };
  }

  async accept(d: Device, s: Mt5Snapshot) {
    if (s.symbol !== d.symbol) throw new ForbiddenError('Unpaired symbol');
    if (s.generation !== d.generation || s.streamId !== d.stream?.id) throw conflict();
    const digest = hashToken(JSON.stringify(s));
    const ack = (received: number, duplicate: boolean) => ({
      sequence: s.sequence,
      receivedAtUtc: new Date(received).toISOString(),
      duplicate,
    });
    if (d.last && s.sequence <= d.last.sequence) {
      if (d.last.digest === digest) return ack(d.last.received, true);
      throw conflict();
    }
    const received = this.clock();
    const observed = Date.parse(s.observedAtUtc);
    if (!Number.isFinite(observed) || Math.abs(received - observed) > 30000)
      throw new ValidationError('Observation outside clock window');
    if (d.last && observed < d.last.observed) throw conflict();
    const last = {
      broker: s.broker ?? null,
      sequence: s.sequence,
      digest,
      received,
      observed,
      connected: s.terminalConnected,
      version: s.eaVersion,
    };
    let quote = d.quote;
    if (s.tick) {
      const tick = s.tick;
      const time =
        tick.utcOffsetMinutes === null
          ? null
          : Date.parse(tick.brokerTimeRaw + 'Z') - tick.utcOffsetMinutes * 60000;
      if (time !== null && (!Number.isFinite(time) || time > observed + 2000))
        throw new ValidationError('Future tick');
      if (quote && quote.time !== null && (time === null || time < quote.time)) throw conflict();
      if (time === null && quote && tick.brokerTimeRaw < quote.tick.brokerTimeRaw) throw conflict();
      quote = { tick, time, spreadPoints: mt5SpreadPoints(s)!, digits: s.digits, point: s.point };
    }
    await this.commit(d, { last, quote });
    return ack(received, false);
  }
}
