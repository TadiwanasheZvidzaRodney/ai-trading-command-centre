import type { Db } from 'mongodb';
import { ACCOUNTING_VERSION } from '@atc/shared';

/** Idempotent, additive migration: never recalculate historical financial values. */
export async function migratePaperLifecycle(db: Db): Promise<void> {
  const marker = 'paper-lifecycle-and-accounting-v2';
  const migrations = db.collection<{ _id: string }>('schema_migrations');
  if (await migrations.findOne({ _id: marker })) return;

  await Promise.all([
    db
      .collection('paper_orders')
      .updateMany(
        { lifecycleVersion: { $exists: false } },
        { $set: { lifecycleVersion: 1, legacyRecord: true } },
      ),
    db
      .collection('paper_positions')
      .updateMany(
        { lifecycleVersion: { $exists: false } },
        { $set: { lifecycleVersion: 1, legacyRecord: true } },
      ),
    db
      .collection('paper_trades')
      .updateMany(
        { accountingVersion: { $exists: false } },
        { $set: { accountingVersion: 1, legacyRecord: true } },
      ),
    db
      .collection('backtest_runs')
      .updateMany(
        { accountingVersion: { $exists: false } },
        { $set: { accountingVersion: 1, legacyRecord: true } },
      ),
  ]);
  try {
    await migrations.updateOne(
      { _id: marker },
      {
        $setOnInsert: {
          name: marker,
          version: 2,
          accountingVersion: ACCOUNTING_VERSION,
          appliedAt: new Date().toISOString(),
        },
      },
      { upsert: true },
    );
  } catch (error) {
    if (
      (error as { code?: number }).code !== 11000 ||
      !(await migrations.findOne({ _id: marker }))
    ) {
      throw error;
    }
  }
}
