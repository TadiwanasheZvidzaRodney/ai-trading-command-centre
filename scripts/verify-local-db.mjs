// This probe is deliberately restricted to the authenticated local replica.
import { MongoClient } from 'mongodb';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import console from 'node:console';
import { URL } from 'node:url';
const uri = process.env.MONGODB_URI;
const url = new URL(uri ?? '');
if (
  url.protocol !== 'mongodb:' ||
  url.hostname !== '127.0.0.1' ||
  url.port !== '27018' ||
  url.username !== 'atc-local-app' ||
  !url.password ||
  url.pathname !== '/atc' ||
  url.searchParams.get('authSource') !== 'atc' ||
  url.searchParams.get('replicaSet') !== 'atc-local' ||
  url.searchParams.get('directConnection') !== 'true' ||
  process.env.MONGODB_DB !== 'atc'
)
  throw new Error('Requires the dedicated local application database');
const client = new MongoClient(uri, { serverSelectionTimeoutMS: 10000 });
try {
  await client.connect();
  const db = client.db('atc');
  const hello = await db.command({ hello: 1 });
  if (hello.setName !== 'atc-local' || !hello.isWritablePrimary) throw new Error('Wrong replica');
  const name = 'atc_local_probe_' + randomUUID().replaceAll('-', '');
  const col = await db.createCollection(name);
  try {
    await client.withSession((s) =>
      s.withTransaction(async () => {
        await col.insertOne({ code: 'probe' }, { session: s });
        await col.updateOne({ code: 'probe' }, { $set: { ok: true } }, { session: s });
      }),
    );
    if ((await col.countDocuments({ ok: true })) !== 1) throw new Error('Transaction unavailable');
  } finally {
    await col.drop();
  }
  let denied = false;
  try {
    await client.db('admin').command({ usersInfo: 1 });
  } catch (e) {
    denied = e?.code === 13;
  }
  if (!denied) throw new Error('Application unexpectedly has administrative access');
  console.log(
    JSON.stringify({
      authenticated: true,
      replica: 'atc-local',
      primary: true,
      transactionPassed: true,
      adminOperationsDenied: true,
    }),
  );
} finally {
  await client.close();
}
