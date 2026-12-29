# Milestone 11.7 — local-first research foundation

This phase leaves the Vercel/Render/Atlas installation and the existing MT5 Observer unchanged.
Local data is not authoritative cloud governance evidence. No synchronization or execution is introduced.
The frozen 30-day prospective registration is unchanged.

## Initial local migration (Fedora / Docker / systemd)

The supported local migration starts with the existing `atc-mongo` container, single-node replica set
`rs0`, and `atc` database. Stop any local API or development clients before taking the backup;
do not use this script against a hosted database. Existing data, credentials and accounts are not deleted.
Run from a trusted checkout with npm dependencies installed:

    bash scripts/local-infra.sh provision
    # Cutover verifies the backup and tests local app authentication/transactions.
    bash scripts/local-infra.sh cutover
    NEXT_PUBLIC_API_URL=http://127.0.0.1:4000 npm run build
    bash scripts/local-infra.sh services

Provision creates named volumes for the new single-node replica set and internal key, a randomly
generated local-only database administrator and distinct application user limited to readWrite on
`atc`. Secrets are stored with mode 0600 in `~/.config/atc-local/`; never commit or paste them in
chat. The original container and volume are retained; cutover disables its restart policy and stops
it to remove the old published unauthenticated port. Do not restart the legacy container on a
network-facing bind. Rollback must be conducted offline or isolated on loopback with the original
backup; never overwrite the new volume.

The backup archive, SHA-256 and before/after collection counts are in
`~/.local/share/atc-local/backups/`. The restore copies only the local application's database,
not system databases or cloud data; it preserves collection data and indexes. New local application
auth state is seeded separately; do not expect a cloud password/session to work locally.

The secure replica uses host `127.0.0.1:27018`, internal replica endpoint `localhost:27017`,
and explicit directConnection for the host app. Never expose this database publicly. The old
developer-only compose now binds to loopback too; it is not the authenticated local deployment.
Docker restart policy starts MongoDB with the Docker daemon. API and web run in user systemd
units, with loopback-only listeners and session authentication. The local API uses development
cookie settings because it is local HTTP. Do not proxy it publicly or share it with untrusted users.
Allow service startup after boot without login via `loginctl enable-linger "$USER"` if permitted by
the host policy. A graphical MT5 session still requires login; this phase does not alter its
startup or cloud pairing.

Local URL: http://127.0.0.1:3000/login
Local generated login is in `~/.config/atc-local/bootstrap-login.txt` (private file).
Local API runs at http://127.0.0.1:4000/health. The normal cloud URL remains unchanged.
Keep the checkout used by the units in place; after intentional code updates rebuild and
restart the local services. The service is not mobile-accessible by design. The local scheduler
is explicitly disabled until the worker and synchronization phases avoid double processing.

    systemctl --user is-active atc-local-api.service atc-local-web.service
    systemctl --user restart atc-local-api.service atc-local-web.service
    loginctl show-user "$USER" -p Linger
    curl -fsS http://127.0.0.1:4000/health
    node --env-file="$HOME/.config/atc-local/runtime.env" scripts/verify-local-db.mjs

The database cutover was performed on 29 Dec 2026: 1,706 local documents restored with matching
collection counts; unauthenticated database access and application admin privileges denied;
authenticated transaction worked. Actual host reboot is a separate optional acceptance check.
Do not reboot the workstation or restart the cloud Observer during a prospective evaluation
solely for a service simulation.

## Read-only production governance audit (Milestone 11.6 follow-up)

After deployment, open the **cloud** Command Centre → MT5 → Execution Control →
Read-only governance diagnostics. Choose the intended connected demo device; click Run audit.
Wait at least 35 seconds and click Refresh audit. Copy the redacted report (the second copy includes
both samples). Do not enter an Atlas credential. This endpoint reads persisted owner/device-scoped
records, journal watermark and bounded ledger document count, unique account key index, revisions,
locks, and matched notification/push receipt counts derived from current lock/cooldown keys. It
does not invoke governance evaluation, create locks, inject trades, write notices, send pushes or
grant execution authority. Normal session access bookkeeping may still occur.

Missing records, stale data, absent locks, no receipts and unexercised cases are explicitly exposed.
A provider-accepted receipt is not proof of mobile delivery; absence of a notification or lock is
not a successful drill. Comparing two readings from a selected device does not establish account
continuity across re-pairing or substantiate exact daily realized P&L, protection, or terminal
enforcement. Use existing duplicate database audit for detailed candle/deal duplicate checks.
Actual shadow journal, terminal emergency recovery, independent historical evidence and the
registered prospective evaluation remain open. Never manufacture passing results.

## Next

11.8 partitioned local tick archives (Parquet/DuckDB); 11.9 bounded local background jobs;
11.10 authenticated selective synchronization with offline recovery; 11.11 retention, backups
and monitoring. No direct cloud-to-local MongoDB connection and no public port forwarding.
