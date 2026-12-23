import { z } from 'zod';
import type { Db } from 'mongodb';
import { AppError } from '../errors.js';

const entry = z.strictObject({
  ticket: z
    .string()
    .trim()
    .regex(/^[1-9][0-9]{0,19}$/),
  strategy: z.string().trim().min(1).max(80),
  netR: z.number().min(-10000).max(10000),
  setup: z.boolean(),
  risk: z.boolean(),
  news: z.boolean(),
  note: z.string().trim().max(500),
});
export const challenge = z.strictObject({
  revision: z.number().int().nonnegative(),
  trades: z
    .array(entry)
    .max(30)
    .refine((rows) => new Set(rows.map((t) => t.ticket)).size === rows.length),
});
type Book = z.infer<typeof challenge>;
const books = (db: Db) => db.collection<Book & { _id: string }>('mt5_challenges');
export async function readChallenge(db: Db, owner: string) {
  const book = await books(db).findOne({ _id: owner });
  return { revision: book?.revision ?? 0, trades: book?.trades ?? [] };
}
export async function saveChallenge(db: Db, owner: string, input: unknown) {
  const { revision, trades } = challenge.parse(input);
  const next = { revision: revision + 1, trades };
  try {
    const result = await books(db).replaceOne({ _id: owner, revision }, next, {
      upsert: revision === 0,
    });
    if (result.matchedCount || result.upsertedCount) return next;
  } catch (e) {
    if (!(e && typeof e === 'object' && 'code' in e && e.code === 11000)) throw e;
  }
  throw new AppError(409, 'CHALLENGE_CONFLICT', 'Challenge updated elsewhere. Reload to review.');
}
