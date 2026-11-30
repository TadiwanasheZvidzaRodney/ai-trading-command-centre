# Paper persistence lifecycle

Paper account mutations use MongoDB transactions and a single account-serialization
document. Every create, fill, modification, cancellation, close, kill-switch update,
and reset first writes the serialization document inside the same transaction. This
causes concurrent exposure-changing transactions to conflict/retry rather than
approve against the same stale snapshot.

## Runtime requirement

MongoDB must be a replica set (a one-member replica set is sufficient locally) or
a sharded cluster. The API checks for a writable replica-set primary at startup;
standalone MongoDB is not accepted. The Docker Compose service enables `rs0` and
initializes its single member. Set `MONGODB_URI` with `replicaSet=rs0` for that
local setup. `withPaperTransaction` maps unsupported standalone deployments to a
clear `TRANSACTIONS_REQUIRED` error; it never silently downgrades production
mutations to non-transactional writes. In-memory test doubles without a Mongo
client use a test-only direct-operation path.

## Transactional lifecycle

- Market order and initial position are inserted in one transaction.
- A limit fill rechecks its server quote, limit condition and authoritative risk
  inside the serialized transaction; order and deterministic `pos_<orderId>`
  position are persisted together.
- Close updates the position/order and upserts one deterministic
  `trade_<positionId>` record in the same transaction. Repeating a completed
  close returns the existing trade.
- Retrying create with its idempotency key returns its existing order and
  position. Retrying fill returns the existing filled state. Cancellation is
  idempotent. Risk edits are serialized and revalidated before the conditional
  pending-order update.
- Reset deletes account orders, positions and trades in one transaction.

Unique partial indexes cover order idempotency keys, order IDs, position IDs and
one trade per position. Existing duplicate data causes index creation to fail
closed for operator review rather than being silently discarded.

## Migration

`migratePaperLifecycle` runs before indexes at API startup. Its additive,
repeatable migration marks pre-lifecycle orders/positions and pre-accounting-v2
trades/backtests as legacy. It does not rewrite prices, fees, balances, or P&L.
Financial history still requires an audited reconciliation; adding lifecycle
markers does not claim that legacy values were repaired.

Automated tests cover transaction callback/guard behavior, explicit standalone
rejection mapping, migration idempotency and preservation of historical values,
plus request-level create/fill/close retries with in-memory stores. The optional
`apps/api/src/db/paper-lifecycle.integration.test.ts` exercises concurrent create,
close and fill against a real replica set; run it with
`MONGODB_TEST_URI='mongodb://localhost:27017/?replicaSet=rs0' npx vitest run
apps/api/src/db/paper-lifecycle.integration.test.ts`. Commit-uncertainty and
process-kill failure injection remain an operational acceptance task.
