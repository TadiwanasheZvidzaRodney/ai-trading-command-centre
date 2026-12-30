# Milestones 11.8–11.11 — local-first research operations

The local research worker runs independently of the existing authenticated localhost API and
web application. It does not attach to MT5, place orders, enable execution, change the cloud
Observer, read Atlas, or restart the frozen 30-day prospective registration. The cloud remains
the authoritative source of demo governance. Nothing in these milestones qualifies a strategy.

## 11.8 — immutable local tick lake

Supported input is the ATC-ARCHIVE/1 report produced by scripts/atc001-archive.mjs and its
original complete ATC-RESEARCH/1.1 chunk CSVs. A report is evidence of prior replay, not an
independent certification of ticks, UTC mapping, historical costs or calendar. Preserve all
originals and the original report; the worker never edits them. Each dataset ID fingerprints
the schedule and source fingerprints. Partitions are ZSTD Parquet under chunk-*/utc_day=*/
and retain exact event ordinal (including repeated timestamps); prices use decimal(38,12).
The exported timestamps are provisional UTC. No gap-filling or tick deduplication.

On the Fedora PC, from a trusted checkout, after 11.7:

    bash scripts/hybrid/install.sh
    PY="$HOME/.local/share/atc-local/hybrid-venv/bin/python"
    WORKER=scripts/hybrid/worker.py
    "$PY" "$WORKER" ingest /absolute/archive /absolute/archive-report.json
    "$PY" "$WORKER" health
    "$PY" "$WORKER" jobs
    "$PY" "$WORKER" query DATASET_ID START_UTC_MILLISECONDS END_UTC_MILLISECONDS --limit 100

The ingest command returns a deterministic queued job ID. The worker validates four source
SHA-256 hashes per chunk before and after conversion, schedule, run metadata, monotonic
timestamps, positive non-crossed quotes, exact row counts, min/max, and round-trip rows.
Publication is via a staged directory rename; repeated identical input verifies the existing
dataset rather than appending rows. Query validates the persisted dataset before returning
at most 1,000 ticks over at most 31 days. It is a local CLI, not a public chart feed. No cloud
Parquet upload. Multiple archives remain separately identified; overlapping archives must
not be unioned as if they were disjoint ticks.

## 11.9 — local jobs and replay

    "$PY" "$WORKER" replay /absolute/archive /absolute/archive-report.json /absolute/schedule.json /absolute/config.json
    "$PY" "$WORKER" retry JOB_ID
    systemctl --user status atc-local-research.service
    journalctl --user -u atc-local-research.service -n 30

A private SQLite WAL queue uses one OS file-locked worker, immutable input file digests,
bounded retry (three attempts), crash recovery, one process at a time, and a two-hour timeout
on existing canonical replay. The source replay still consumes original CSVs to maintain
detector parity and the existing simulation evidence contract; DuckDB is the analytical
storage/query engine, not a replacement for the strategy simulator. Replay remains
hypothetical/unverified. Jobs/results stay local. Use the prior registered configuration
unchanged for the prospective run; exploratory configurations are separate jobs.
No scheduler duplication, autonomous strategy selection or promotion to live execution.

The service is boot-enabled with user lingering configured in 11.7. For manual tests with
the service stopped, use the once command. The worker refuses to start jobs below 1 GiB free.
Plan sufficient storage for input, staging, DuckDB spill, output and backups; this floor is
not a capacity estimate for a large archive. Staged remnants after a hard kill are reported,
never auto-deleted. An interrupted job can be retried; review failed jobs and disk first.

## 11.10 — selective authenticated summary transfer

No always-on tunnel, local database exposed to the WAN, cloud database credential on the
local machine, or silent background exports. Select a dataset explicitly:

    "$PY" "$WORKER" summary DATASET_ID

The returned path is a tiny JSON envelope in the private durable outbox. Open the existing
**cloud** Command Centre using your normal authenticated session → Settings → Local research
summaries. Choose the exported JSON, confirm the share checkbox, upload, and download the
receipt. Never select a CSV, Parquet, original report, MT5 credential or runtime environment
file. Client and server reject unexpected fields. Only dataset ID, symbol, tick/chunk counts,
exported time range, report hash and unverified qualification are allowed.

    "$PY" "$WORKER" ack /absolute/downloaded-receipt.json

No server-to-local callback. A lost connection or receipt leaves the outbox pending; reupload
the identical file after reconnecting. Cloud storage is owner-scoped, capped at 128 summaries,
and atomic/idempotent by dataset ID; conflicting content is refused. The receipt is a matching
application acknowledgement, not a cryptographically signed audit proof. Transfer is deliberately
user-mediated to reuse the authenticated browser without asking for cloud credentials. Automatic
unattended cloud synchronization is not implemented. Read-only local or cloud Settings lists
uploaded summaries for that signed-in account, not remote control of jobs.

## 11.11 — backup, recovery and monitoring

    "$PY" "$WORKER" health
    "$PY" "$WORKER" jobs
    journalctl --user -u atc-local-research-health.service -n 10
    "$PY" "$WORKER" backup /private/external-disk/hybrid-backups
    "$PY" "$WORKER" verify-backup /private/external-disk/hybrid-backups/hybrid-...
    "$PY" "$WORKER" restore /private/external-disk/hybrid-backups/hybrid-... /private/isolated-restore
    "$PY" "$WORKER" --state /private/isolated-restore health
    "$PY" "$WORKER" retention /private/external-disk/hybrid-backups --keep 7

Backups serialize with the worker, snapshot SQLite and committed datasets/results/outbox,
verify hashes and SQLite integrity and restore only to a new directory. If busy, retry
during an idle window. Keep an external encrypted disk and backup the unchanged raw archive
and source reports separately (not contained in the derived lake backup). Health timer logs
queue counts, free space, pending summaries and staged remnants every 15 minutes, without
credentials or account identifiers. Retention is a verified **review plan**; it never deletes
original data, staging directories, or backups automatically. Keep at least two verified
copies. Re-run backups after material changes. No automatic backup schedule because storage
destination and capacity need explicit selection.

Local MongoDB backup is separate. During an agreed local maintenance window, stop the local
API and every other local DB writer, not the cloud Observer:

    systemctl --user stop atc-local-api.service
    bash scripts/hybrid/backup-mongo.sh /private/external-disk/mongo-backups
    systemctl --user start atc-local-api.service

Always restart the local API after the maintenance attempt, even on failure. The script
requires the 11.7 loopback container, uses the private local DB credentials only, dumps
only atc, compares counts before/after, and restores into a disposable network-isolated
container, comparing counts and verifying checksums. It never restores into the live DB.
Count parity is not full document-by-document semantic verification; retain the 11.7
original backup and verify application behavior in a separate restore test before any
actual disaster recovery. Never use against Atlas. Keep local credential files and replica
key recovery material securely backed up separately; do not put them in Git.

## Acceptance and remaining verification

Run Python fixture tests (Parquet round-trip, equal-time events, corrupt input/partitions,
job interruption, retry cap, outbox matching, backup/restore), existing full CI and Mongo
summary integration tests. On the actual workstation verify 18 chunks, 72 source hashes,
58,037,588 rows, local worker restart, disk footprint, duration, bounded queries, isolated
restore and the cloud authenticated summary receipt. Verify cloud Observer still fresh,
governance diagnostics via 11.7, and unexercised shadow/broker/qualification tests separately.
No fixture test substitutes for actual workstation, cloud, broker or forward evidence.
