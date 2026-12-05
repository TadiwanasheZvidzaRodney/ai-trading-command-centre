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

Automated tests cover transaction callback/guard behavior, standalone rejection,
migration and request-level retries. The optional
`apps/api/src/db/paper-lifecycle.integration.test.ts` uses an explicitly
provisioned, uncredentialed disposable local replica set named `task014rs` on
a non-default port. It refuses the default port and creates and drops only
randomly named databases bearing its ownership marker. Run it with
`MONGODB_TEST_URI='mongodb://127.0.0.1:PORT/?directConnection=true&replicaSet=task014rs' npx vitest run apps/api/src/db/paper-lifecycle.integration.test.ts`,
substituting that disposable instance's port.

On 2026-12-05 nine tests passed against an isolated MongoDB 8 replica set.
They exercised concurrent create/fill/close, retries, correlation and kill-switch
gates, accounting, preservation of legacy data, and rollback after injected
write-validation failures. A synchronized competing-order test observed an
account-guard write conflict and a retry, then confirmed the losing order was
rejected by the correlation gate after the winner committed. One test killed an
application process after the order and position writes were acknowledged in an
open transaction but before commit. A new process retried the order successfully
while preserving existing history and the kill switch. The disposable MongoDB
instance used a 10-second transaction lifetime; the default cleanup may take longer.

An additional opt-in test, `apps/api/src/db/paper-server-restart.integration.test.ts`,
creates and removes its own labeled MongoDB 8 Docker container. On 2026-12-05 it
killed the single-node server after the order and position writes were acknowledged
but before commit, restarted it, verified the uncommitted writes were absent, and
retried without duplicating the order or losing committed history. It also checked
the kill-switch gate after recovery. Run it with
`MONGODB_SERVER_RESTART_TEST=1 npm test -- apps/api/src/db/paper-server-restart.integration.test.ts`;
it requires a local Docker socket and an already available `mongo:8.0` image.

A separate opt-in test, `apps/api/src/db/paper-unknown-commit.integration.test.ts`,
uses an isolated MongoDB failpoint to return an `UnknownTransactionCommitResult`
write-concern error after commit. On 2026-12-05 it observed the committed order
and position before the driver retried the same commit, then verified an
idempotent application retry, preserved history and the kill-switch gate. Run
`MONGODB_UNKNOWN_COMMIT_TEST=1 npm test -- apps/api/src/db/paper-unknown-commit.integration.test.ts`;
it also requires a local Docker socket and an already available `mongo:8.0` image.

Additional coverage injects repeated post-commit write-concern-error replies until
the bounded driver retry window expires; the service reconciles the durable order,
and a fresh-client idempotent retry confirms exactly one order and position. An
owned loopback TCP proxy also drops a successful commit response only after a
separate mongosh read confirms the order and position are committed; the test then
checks recovery and idempotency. Replica-set failover and uninterrupted application
availability remain unverified.

In-memory scheduler tests also cover a stopped/restarted scheduler and
controlled marking versus concurrent close races. They check that a closed
position is not overwritten by an older mark, that only the winning evaluator
reports a close, and that recovery uses the current quote rather than
inventing a fill during downtime.

The opt-in `apps/api/src/db/paper-scheduler-restart.integration.test.ts` uses
an owned single-node MongoDB 8 Docker container and synthetic quotes. On
2026-12-05 it killed a test API process during a scheduler evaluation blocked
at a synthetic quote provider, held a target quote while the API was down, then
restarted the API and verified that it marked at the current quote rather than
inventing a downtime fill. A later target quote produced one close and the
expected account balance and equity, while the order and kill-switch state
survived. The test also killed the restarted process after position, order and
trade writes were acknowledged inside a single close transaction but before
commit. After the transaction aborted and another restart, no partial close
remained; a later target produced one trade and the expected account balance.
Run `MONGODB_SCHEDULER_RESTART_TEST=1 npm test -- apps/api/src/db/paper-scheduler-restart.integration.test.ts`;
it requires a local Docker socket and an already available `mongo:8.0` image.
This uses the server builder with synthetic providers, not the production
entrypoint, and does not test stop triggers, ambiguous close commits, multiple
scheduler processes, historical price replay or network faults. The disposable
server's transaction lifetime was set to 30 seconds; default cleanup can take
longer. Do not enable scheduling on this evidence alone.
