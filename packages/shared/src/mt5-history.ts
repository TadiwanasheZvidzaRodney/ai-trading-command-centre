import { z } from 'zod';
import { D } from './money';
import { mt5SnapshotSchema } from './mt5';

export const mt5Frame = z.enum(['M1', 'M5', 'M15', 'H1']);
export type Mt5Frame = z.infer<typeof mt5Frame>;
export const frameSeconds = { M1: 60, M5: 300, M15: 900, H1: 3600 } as const;
const value = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,8})?$/)
  .refine((s) => /[1-9]/.test(s));
const bar = z.strictObject({
  brokerOpen: z.int().min(946684800).max(4102444800),
  open: value,
  high: value,
  low: value,
  close: value,
  tickVolume: z.string().regex(/^(0|[1-9]\d{0,18})$/),
});
export const mt5HistoryBatch = z
  .strictObject({
    version: z.literal(1),
    streamId: mt5SnapshotSchema.shape.streamId,
    generation: mt5SnapshotSchema.shape.generation,
    symbol: mt5SnapshotSchema.shape.symbol,
    timeframe: mt5Frame,
    basis: z.enum(['bid', 'last']),
    digits: mt5SnapshotSchema.shape.digits,
    offsetMinutes: z.int().min(-720).max(840),
    revision: z.int().nonnegative(),
    bars: z.array(bar).max(48),
  })
  .superRefine((batch, ctx) => {
    let previous = 0;
    for (const [i, b] of batch.bars.entries()) {
      const valid = [b.open, b.high, b.low, b.close].every(
        (v) => value.safeParse(v).success && (v.split('.')[1]?.length ?? 0) === batch.digits,
      );
      if (
        !valid ||
        b.brokerOpen <= previous ||
        b.brokerOpen % frameSeconds[batch.timeframe] !== 0 ||
        D(b.low).gt(b.open) ||
        D(b.low).gt(b.close) ||
        D(b.high).lt(b.open) ||
        D(b.high).lt(b.close)
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['bars', i],
          message: 'Invalid OHLC, precision or bar order',
        });
      }
      previous = b.brokerOpen;
    }
  });
export type HistoryBatch = z.infer<typeof mt5HistoryBatch>;
export type HistoryProgress = {
  revision: number;
  through: number;
  basis: HistoryBatch['basis'];
  updatedAt: string;
};
