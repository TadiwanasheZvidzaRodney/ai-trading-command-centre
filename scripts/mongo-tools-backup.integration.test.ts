import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { BSON, Binary, Decimal128, Long, ObjectId } from 'mongodb';
import { describe, expect, it } from 'vitest';

// This test creates and removes only its own container and anonymous volumes.
// It never uses an application MongoDB URI, network, published port or bind mount.
const integration = process.env.ATC_MONGO_TOOLS_BACKUP_TEST === '1' ? describe : describe.skip;
const source = 'atc_fixture_source';
const target = 'atc_fixture_restored';
const dockerEnv = { PATH: process.env.PATH, HOME: process.env.HOME };

function docker(...args: string[]): string {
  return execFileSync('docker', ['--host', 'unix:///var/run/docker.sock', ...args], {
    encoding: 'utf8',
    env: dockerEnv,
    timeout: 60_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function mongo(container: string, script: string): string {
  return docker(
    'exec',
    container,
    'mongosh',
    '--quiet',
    '--norc',
    '--host',
    '127.0.0.1:27017',
    '--eval',
    script,
  );
}

integration('isolated quiescent MongoDB tools backup', () => {
  it('restores representative BSON, metadata and query behavior to an empty different database', async () => {
    const name = `atc-mongo-backup-test-${randomUUID()}`;
    // --pull=never prevents an implicit registry access. No user-provided configuration is passed.
    const container = docker(
      'create',
      '--pull=never',
      '--name',
      name,
      '--network',
      'none',
      'mongo:8.0',
    );
    let volumes: string[] = [];
    try {
      const info = JSON.parse(docker('inspect', container))[0];
      expect(info.HostConfig.NetworkMode).toBe('none');
      expect(info.HostConfig.PortBindings ?? {}).toEqual({});
      expect(info.Mounts.every((mount: { Type: string }) => mount.Type === 'volume')).toBe(true);
      volumes = info.Mounts.map((mount: { Name: string }) => mount.Name);
      docker('start', container);

      let ready = false;
      for (let attempt = 0; attempt < 30; attempt++) {
        try {
          mongo(container, 'db.adminCommand({ping: 1})');
          ready = true;
          break;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
      }
      expect(ready).toBe(true);
      expect(source).not.toBe(target);
      expect(
        mongo(container, `print(db.getSiblingDB('${target}').getCollectionNames().length)`),
      ).toBe('0');

      // Fixtures are entirely synthetic. The fixed future expiry avoids TTL deletion during the test.
      mongo(
        container,
        `
        const d = db.getSiblingDB('${source}');
        d.createCollection('paper_orders', {
          validator: {$jsonSchema: {bsonType: 'object', required: ['orderId', 'status']}},
          validationLevel: 'strict', validationAction: 'error'
        });
        d.paper_orders.createIndex({idempotencyKey: 1}, {
          name: 'paper_idempotency', unique: true,
          partialFilterExpression: {idempotencyKey: {$type: 'string'}}
        });
        d.sessions.createIndex({expiresAt: 1}, {name: 'session_expiry', expireAfterSeconds: 0});
        d.backtest_runs.createIndex({runId: 1}, {name: 'run_id', unique: true});
        d.createCollection('empty_collection', {validator: {kind: {$type: 'string'}}});
        d.auth_state.insertOne({_id: 'configured-account-v1', id: 'fixture-user', username: 'fixture',
          passwordHash: 'synthetic-not-a-password-hash', generation: 'fixture-generation'});
        d.sessions.insertOne({tokenHash: 'synthetic-token-hash', userId: 'fixture-user',
          expiresAt: ISODate('2099-01-01T00:00:00Z')});
        d.paper_orders.insertOne({_id: ObjectId('64b000000000000000000001'), orderId: 'order-1',
          idempotencyKey: 'fixture-key', status: 'filled', instrument: 'XAU/USD',
          createdAt: ISODate('2024-01-02T03:04:05Z'), price: Decimal128('2034.125'),
          sequence: Long('9007199254740993'), marker: BinData(0, 'AQID')});
        d.paper_positions.insertOne({positionId: 'position-1', orderId: 'order-1', status: 'open'});
        d.paper_trades.insertOne({tradeId: 'trade-1', positionId: 'position-1', realizedPnL: 12.5});
        d.backtest_runs.insertOne({runId: 'run-1', inputHash: 'fixture-input', instrument: 'XAU/USD'});
        d.backtest_capacity.insertOne({_id: 'pinned-runs-v1', count: 1, bytes: 12345});
      `,
      );

      // No writers run between seeding, dump and restore; archive stays inside the owned container.
      docker(
        'exec',
        container,
        'mongodump',
        '--host=127.0.0.1:27017',
        `--db=${source}`,
        '--archive=/tmp/fixture.archive',
      );
      expect(
        mongo(container, `print(db.getSiblingDB('${target}').getCollectionNames().length)`),
      ).toBe('0');
      docker(
        'exec',
        container,
        'mongorestore',
        '--host=127.0.0.1:27017',
        '--archive=/tmp/fixture.archive',
        `--nsFrom=${source}.*`,
        `--nsTo=${target}.*`,
      );

      const raw = mongo(
        container,
        `
        const d = db.getSiblingDB('${target}');
        let invalidCode, duplicateCode;
        try { d.paper_orders.insertOne({status: 'pending'}); } catch (e) { invalidCode = e.code; }
        try { d.paper_orders.insertOne({orderId: 'duplicate', status: 'pending', idempotencyKey: 'fixture-key'}); }
        catch (e) { duplicateCode = e.code; }
        print(EJSON.stringify({
          collections: d.getCollectionNames().sort(),
          auth: d.auth_state.findOne({_id: 'configured-account-v1'}),
          session: d.sessions.findOne({tokenHash: 'synthetic-token-hash', userId: 'fixture-user'}),
          order: d.paper_orders.findOne({orderId: 'order-1', status: 'filled'}),
          position: d.paper_positions.findOne({orderId: 'order-1', status: 'open'}),
          trade: d.paper_trades.findOne({positionId: 'position-1'}),
          run: d.backtest_runs.findOne({runId: 'run-1', inputHash: 'fixture-input'}),
          capacity: d.backtest_capacity.findOne({_id: 'pinned-runs-v1'}),
          emptyCount: d.empty_collection.countDocuments(),
          options: d.getCollectionInfos({name: 'paper_orders'})[0].options,
          emptyOptions: d.getCollectionInfos({name: 'empty_collection'})[0].options,
          paperIndex: d.paper_orders.getIndexes().find(i => i.name === 'paper_idempotency'),
          sessionIndex: d.sessions.getIndexes().find(i => i.name === 'session_expiry'),
          runIndex: d.backtest_runs.getIndexes().find(i => i.name === 'run_id'),
          invalidCode, duplicateCode
        }, {relaxed: false}));
      `,
      );
      const result = BSON.EJSON.parse(raw, { relaxed: true });
      expect(result.collections).toEqual([
        'auth_state',
        'backtest_capacity',
        'backtest_runs',
        'empty_collection',
        'paper_orders',
        'paper_positions',
        'paper_trades',
        'sessions',
      ]);
      expect(result.auth).toMatchObject({
        _id: 'configured-account-v1',
        id: 'fixture-user',
        username: 'fixture',
        passwordHash: 'synthetic-not-a-password-hash',
        generation: 'fixture-generation',
      });
      expect(result.session).toMatchObject({
        tokenHash: 'synthetic-token-hash',
        userId: 'fixture-user',
        expiresAt: new Date('2099-01-01T00:00:00Z'),
      });
      expect(result.order).toMatchObject({
        orderId: 'order-1',
        idempotencyKey: 'fixture-key',
        status: 'filled',
        instrument: 'XAU/USD',
        createdAt: new Date('2024-01-02T03:04:05Z'),
      });
      expect(result.order._id).toBeInstanceOf(ObjectId);
      expect(result.order._id.toHexString()).toBe('64b000000000000000000001');
      expect(result.order.price).toBeInstanceOf(Decimal128);
      expect(result.order.price.toString()).toBe('2034.125');
      // Parse without relaxed number conversion to retain a 64-bit value above JS's safe range.
      const exact = BSON.EJSON.parse(raw, { relaxed: false });
      expect(exact.order.sequence).toBeInstanceOf(Long);
      expect(exact.order.sequence.toString()).toBe('9007199254740993');
      expect(exact.order.marker).toBeInstanceOf(Binary);
      expect(Buffer.from(exact.order.marker.buffer).toString('hex')).toBe('010203');
      expect(result.position).toMatchObject({
        positionId: 'position-1',
        orderId: 'order-1',
        status: 'open',
      });
      expect(result.trade).toMatchObject({
        tradeId: 'trade-1',
        positionId: 'position-1',
        realizedPnL: 12.5,
      });
      expect(result.run).toMatchObject({
        runId: 'run-1',
        inputHash: 'fixture-input',
        instrument: 'XAU/USD',
      });
      expect(result.capacity).toMatchObject({ _id: 'pinned-runs-v1', count: 1, bytes: 12345 });
      expect(result.emptyCount).toBe(0);
      expect(result.options).toMatchObject({
        validator: { $jsonSchema: { bsonType: 'object', required: ['orderId', 'status'] } },
        validationLevel: 'strict',
        validationAction: 'error',
      });
      expect(result.emptyOptions).toMatchObject({ validator: { kind: { $type: 'string' } } });
      expect(result.paperIndex).toMatchObject({
        key: { idempotencyKey: 1 },
        unique: true,
        partialFilterExpression: { idempotencyKey: { $type: 'string' } },
      });
      expect(result.sessionIndex).toMatchObject({ key: { expiresAt: 1 }, expireAfterSeconds: 0 });
      expect(result.runIndex).toMatchObject({ key: { runId: 1 }, unique: true });
      expect(result.invalidCode).toBe(121);
      expect(result.duplicateCode).toBe(11000);
    } finally {
      // The ID comes only from our successful docker create, never from discovery or user input.
      docker('rm', '-f', '-v', container);
      expect(docker('ps', '-aq', '--no-trunc', '--filter', `id=${container}`)).toBe('');
      for (const volume of volumes) {
        expect(docker('volume', 'ls', '-q', '--filter', `name=^${volume}$`)).toBe('');
      }
    }
  }, 180_000);
});
