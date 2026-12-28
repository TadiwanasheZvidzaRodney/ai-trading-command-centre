import {
  shadowRiskPolicy,
  shadowRiskRequest,
  shadowRiskResponse,
  calculateShadowRisk,
  shadowRiskUnavailable,
  type ShadowRiskResult,
} from '@atc/shared';
import type { Db } from 'mongodb';
import { AppError, NotFoundError } from '../errors.js';
import type { Observer } from './journal.js';

const within = (time: number, now: number, limit: number) =>
  Number.isFinite(time) && time <= now && now - time <= limit;
export async function previewShadowRisk(
  db: Db,
  ownerId: string,
  deviceId: string,
  input: unknown,
  now = Date.now(),
) {
  const assumptions = shadowRiskRequest.parse(input);
  let device: Observer | null;
  try {
    device = await db.collection<Observer>('mt5_devices').findOne({ _id: deviceId, ownerId });
  } catch {
    throw new AppError(503, 'SHADOW_RISK_UNAVAILABLE', 'Shadow risk snapshot unavailable');
  }
  if (!device) throw new NotFoundError();
  const { last, quote, journal } = device;
  let quoteAtUtc: string | null = null,
    accountAtUtc: string | null = null;
  let result: ShadowRiskResult;
  if (
    !device.verifier ||
    !device.stream ||
    !last?.connected ||
    !quote ||
    quote.time === null ||
    !within(last.received, now, shadowRiskPolicy.maxQuoteAgeMs) ||
    !within(last.observed, now, shadowRiskPolicy.maxQuoteAgeMs) ||
    !within(quote.time, now, shadowRiskPolicy.maxQuoteAgeMs) ||
    !last.broker
  ) {
    result = shadowRiskUnavailable(
      'quote-unavailable',
      'Fresh authenticated broker quote and specifications are required.',
    );
  } else {
    quoteAtUtc = new Date(quote.time).toISOString();
    const observed = Date.parse(journal?.snapshot.observedAtUtc ?? '');
    const received = Date.parse(journal?.received ?? '');
    if (
      !journal ||
      journal.generation !== device.generation ||
      !within(observed, now, shadowRiskPolicy.maxJournalAgeMs) ||
      !within(received, now, shadowRiskPolicy.maxJournalAgeMs) ||
      Math.abs(received - observed) > 30000
    ) {
      result = shadowRiskUnavailable(
        'journal-unavailable',
        'Fresh account snapshot from the current Observer generation is required.',
      );
    } else {
      accountAtUtc = new Date(observed).toISOString();
      const a = journal.snapshot;
      result = calculateShadowRisk(
        {
          broker: last.broker,
          point: quote.point,
          bid: quote.tick.bid,
          ask: quote.tick.ask,
          accountCurrency: a.currency,
          balance: a.balance,
          equity: a.equity,
          freeMargin: a.freeMargin,
          margin: a.margin,
          positionCount: a.positions.length,
        },
        assumptions,
      );
    }
  }
  const response = shadowRiskResponse.safeParse({
    policy: shadowRiskPolicy.version,
    side: 'long',
    executionAllowed: false,
    costsVerified: false,
    marginVerified: false,
    pendingOrdersVerified: false,
    dailyLossVerified: false,
    checkedAtUtc: new Date(now).toISOString(),
    quoteAtUtc,
    accountAtUtc,
    assumptions,
    result,
  });
  if (!response.success)
    throw new AppError(503, 'SHADOW_RISK_UNAVAILABLE', 'Shadow risk snapshot invalid');
  return response.data;
}
