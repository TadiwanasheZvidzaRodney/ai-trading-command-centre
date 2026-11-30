import type { ClientSession, Db } from 'mongodb';
import { AppError } from '../errors.js';

/** Execute an account lifecycle operation transactionally and serialize risk decisions. */
export async function withPaperTransaction<T>(
  db: Db,
  operation: (session?: ClientSession) => Promise<T>,
): Promise<T> {
  const client = db.client;
  // Lightweight in-memory test doubles do not provide a MongoClient session.
  if (!client) return operation();
  const session = client.startSession();
  let result!: T;
  try {
    await session.withTransaction(async () => {
      // This single-document write serializes transactions that approve risk or
      // mutate the paper account; Mongo retries a transaction write conflict.
      await db
        .collection('settings')
        .updateOne(
          { key: 'paper-account-serialization' },
          { $inc: { version: 1 }, $setOnInsert: { key: 'paper-account-serialization' } },
          { upsert: true, session },
        );
      result = await operation(session);
      return result;
    }, {
      readConcern: { level: 'snapshot' },
      writeConcern: { w: 'majority' },
      readPreference: 'primary',
    });
    return result;
  } catch (error) {
    const mongoError = error as { code?: number; codeName?: string; message?: string };
    if (
      mongoError.code === 20 ||
      mongoError.codeName === 'IllegalOperation' ||
      /Transaction numbers are only allowed|replica set member or mongos/i.test(
        mongoError.message ?? '',
      )
    ) {
      throw new AppError(
        503,
        'TRANSACTIONS_REQUIRED',
        'Paper trading mutations require MongoDB replica-set transaction support',
      );
    }
    throw error;
  } finally {
    await session.endSession();
  }
}
