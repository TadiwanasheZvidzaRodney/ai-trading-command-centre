import { z } from 'zod';
import { D } from './money';

// Fixed-point strings preserve the broker's quoted precision through JSON.
const price = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,8})?$/)
  .refine((s) => /[1-9]/.test(s), 'Expected a positive price');

const currency = z.string().regex(/^[A-Z0-9]{3,12}$/);
const positive = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,12})?$/)
  .refine((s) => /[1-9]/.test(s));

// Loss tick value is already per lot in account currency.
export const mt5BrokerSchema = z
  .strictObject({
    baseCurrency: z.literal('XAU'),
    profitCurrency: z.literal('USD'),
    marginCurrency: currency,
    accountCurrency: currency,
    contractSize: positive,
    tickSize: price,
    tickValueLoss: positive,
    tickValueProfit: positive,
    volumeMin: price,
    volumeMax: price,
    volumeStep: price,
    stopsLevel: z.int().min(0).max(2147483647),
    freezeLevel: z.int().min(0).max(2147483647),
  })
  .superRefine((spec, ctx) => {
    const { volumeMin: min, volumeMax: max, volumeStep: step } = spec;
    if (![min, max, step].every((v) => price.safeParse(v).success)) return;
    if (D(min).gt(max) || !D(min).mod(step).isZero() || !D(max).mod(step).isZero()) {
      ctx.addIssue({
        code: 'custom',
        path: ['volumeStep'],
        message: 'Inconsistent broker volume grid',
      });
    }
  });
export type Mt5Broker = z.infer<typeof mt5BrokerSchema>;

const tick = z.strictObject({
  brokerTimeRaw: z.iso.datetime({ local: true, precision: 3 }).refine((s) => !s.endsWith('Z')),
  utcOffsetMinutes: z.int().min(-720).max(840).nullable(),
  bid: price,
  ask: price,
});

export const mt5ObservationSchema = z
  .strictObject({
    version: z.literal(1),
    eaVersion: z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/),
    accountMode: z.literal('demo'),
    observedAtUtc: z.iso.datetime(),
    terminalConnected: z.boolean(),
    symbol: z.string().regex(/^[A-Za-z0-9._#-]{1,64}$/),
    digits: z.int().min(0).max(8),
    point: price,
    tick: tick.optional(),
    broker: mt5BrokerSchema.optional(),
  })
  .superRefine((value, ctx) => {
    // Validate structure before parsing untrusted strings with Decimal.
    const { digits, point, tick } = value;
    if (!Number.isInteger(digits) || digits < 0 || digits > 8) return;
    if (point !== D(10).pow(-digits).toFixed(digits)) {
      ctx.addIssue({ code: 'custom', path: ['point'], message: 'Point and digits disagree' });
    }
    if (value.broker) {
      const size = value.broker.tickSize;
      if (
        !tick ||
        !price.safeParse(size).success ||
        !price.safeParse(point).success ||
        !D(size).mod(point).isZero() ||
        ![tick.bid, tick.ask].every((v) => price.safeParse(v).success && D(v).mod(size).isZero())
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['broker'],
          message: 'Expected a current quote on the broker tick grid',
        });
      }
    }
    if (!tick) return;
    if (!value.terminalConnected) {
      ctx.addIssue({
        code: 'custom',
        path: ['tick'],
        message: 'Disconnected observations cannot carry quotes',
      });
    }
    const valid = [tick.bid, tick.ask].every(
      (s) => price.safeParse(s).success && (s.split('.')[1]?.length ?? 0) === digits,
    );
    if (!valid || D(tick.ask).lt(tick.bid)) {
      ctx.addIssue({
        code: 'custom',
        path: ['tick'],
        message: 'Invalid quote precision or crossed market',
      });
    }
  });

export type Mt5Observation = z.infer<typeof mt5ObservationSchema>;

// Only the future authenticated transport supplies these fields.
export const mt5SnapshotSchema = mt5ObservationSchema.safeExtend({
  streamId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  generation: z.int().positive(),
  sequence: z.int().positive(),
});

export type Mt5Snapshot = z.infer<typeof mt5SnapshotSchema>;

export function mt5SpreadPoints({ tick, point }: Mt5Observation): string | null {
  return tick ? D(tick.ask).minus(tick.bid).div(point).toFixed(0) : null;
}
