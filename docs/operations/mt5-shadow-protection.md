# Milestone 11.4 — Shadow protection and reconciliation

## Scope

The new lifecycle is an isolated deterministic synthetic fixture, not a broker adapter or an execution engine. It uses integer ticks/lot steps, a single long plan, exact sequence numbers and one position report. It requires the stop below Bid and target above Ask, both outside a supplied minimum distance. Acknowledgement must reproduce the full planned entry, volume, stop and target; a rejected, partial, missing, unexpected or duplicate response latches a terminal halt. An observed Bid crossing is a simulated exit trigger, not a fill or a guaranteed price. Closure requires a separate synthetic acceptance and flat report. No automatic repair, retries, re-entry, P/L or execution claims. All states are in-memory, with no permission to restore from a prior run.

Run the native CI guard (which includes the same lifecycle drills) and compile the standalone ATC_Verify_ShadowProtection script. When manually run, the script uses only fixed synthetic data, without account access or orders. It prints the number of passed drills. It does not consume Observer data or connect to the existing Executor.

## Local shadow emergency behavior

ATC_Executor remains observation-only and every candidate remains blocked. A changed demo binding, disconnect, expired offset evidence, reported position or pending order, or disabled shadow flag stops the session and removes the EA, never closes or modifies broker positions. A stale/invalid quote or spread limit blocks the candidate, not a simulated fill. Recover only by inspecting the audit and manually attaching with a new unique session tag; prior files cannot be reused. No automatic resume or replay. The existing audit format now permits one final blocked halt row containing the last known bar reference (not exact halt wall-clock time). Offline verifier rejects subsequent rows in the same journal. Disk failure, terminal crash or removal may leave no final row, so its absence is not evidence that the session ended cleanly.

## Command Centre

The owner-scoped read-only protection evidence endpoint samples the same current Observer document, validating receipt/quote age (15s), journal age (60s), generation and observed/received skew. The existing Execution control panel displays the reported open-position count and reserved-margin presence. It does not infer pending-order absence or stop/target installation: the existing journal does not capture those fields. No terminal synthetic lifecycle report is uploaded, matched to a real position or treated as qualification. The gate stays open. No position IDs, quantities or account identifiers are exposed by this endpoint.

## Open acceptance gates

Live demo comparison of risk estimates; local shadow observation and disconnect/recovery drill; actual broker pending-order and protection telemetry; authenticated cross-boundary lifecycle reconciliation with durable unique IDs; independent historical and prospective research qualification. A successful compile or synthetic drill cannot close these gates. Do not attach the updated EA until the user elects a separate demo validation session. No orders, modifications or live-account support are implemented.
