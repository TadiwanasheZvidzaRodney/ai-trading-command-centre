import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, rmdirSync, statSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { BSON, MongoClient, ObjectId } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { restoreSnapshot } from './backup-restore-drill.js';

const uri = process.env.MONGODB_TEST_URI;

describe.skipIf(!uri)('backup and restore drill with MongoDB', () => {
  it('restores BSON identity and dates from a private archive', async () => {
    const suffix = randomUUID().replaceAll('-', '').slice(0, 20);
    const source = `atc_dt_${suffix}`;
    const target = `atc_rt_${suffix}`;
    const client = new MongoClient(uri!);
    const id = new ObjectId();
    const timestamp = new Date('2024-01-02T03:04:05.000Z');
    let archive: string | undefined;

    await client.connect();
    try {
      await client.db(source).collection('paper_trades').insertOne({ _id: id, timestamp });
      const output = execFileSync(
        path.resolve('node_modules/.bin/tsx'),
        ['scripts/backup-restore-drill.ts', '--drill'],
        { encoding: 'utf8', env: { ...process.env, MONGODB_URI: uri, MONGODB_DB: source } },
      );
      const match = /"backupFile":\s*"([^"]+)"/.exec(output);
      expect(match).not.toBeNull();
      archive = match![1]!;
      expect(statSync(archive).mode & 0o077).toBe(0);
      expect(statSync(path.dirname(archive)).mode & 0o077).toBe(0);
      const snapshot = BSON.EJSON.parse(readFileSync(archive, 'utf8'), { relaxed: false }) as Record<string, unknown[]>;
      await restoreSnapshot(client, target, snapshot);
      const restored = await client.db(target).collection('paper_trades').findOne({ _id: id });
      expect(restored?.timestamp).toEqual(timestamp);
      expect(restored?._id).toEqual(id);
    } finally {
      await client.db(source).dropDatabase();
      await client.db(target).dropDatabase();
      await client.close();
      if (archive) {
        unlinkSync(archive);
        if (path.basename(path.dirname(archive)).startsWith('atc-backup-')) {
          rmdirSync(path.dirname(archive));
        }
      }
    }
  }, 30_000);
});
