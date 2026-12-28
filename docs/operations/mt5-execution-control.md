# Milestone 11.2 — Execution control and review approval

The MT5 workspace now includes a terminal selector and execution control panel. The panel is session-owner scoped and shows an unconditional execution lock, observer freshness, local Executor unverified status, review approval state and six open research/safety gates. A review is not a trade authorization and never activates the terminal. The shadow EA still requires manual local opt-in; no API sends it an approval.

## Contract and state

GET and POST /api/v1/mt5/devices/:id/execution-control use existing session authentication, CSRF checks, device ownership, MT5 feature gating and no-store responses. The only mutations are an explicit shadow-review confirmation or revocation. The server fixes strategy ATC-001/1.0.0, mode shadow-review and a 24-hour expiry. All execution, research qualification, remote activation and local Executor verification flags are hard-coded false. No order data or credential is accepted. A fresh connected Observer stream is required to approve. A disconnect or stale quote makes a current review unavailable; a change of generation (including credential rotation or replacement stream) invalidates it. Expiry is evaluated server-side on read. Revocation is possible even if the observer is offline. A new approval requires the current revision. No approval can be delivered to MT5.

The collection mt5_shadow_approvals uses the unique existing MongoDB _id index on device ID, scoped to the paired owner, and conditional replace by revision to prevent duplicate/concurrent updates. The most recent 20 decisions are retained with server UTC timestamps; this is a bounded review history, not a broker execution ledger. No migration or environment changes are necessary. The UI caches only owner-scoped status, blocks changes on request error, validates server response and never presents a review as execution permission.

## Verification and deferred work

Use a paired demo Observer to inspect the panel; check owner isolation, stale quotes, explicit confirmation, revision conflicts, expiration, revocation and device rotation. Do not activate EA or place orders. Keep Milestone 10.4 research gates and Milestone 11.1 live shadow verification open. Broker-aware sizing, protection, reconciliation and qualification still need separate work and testing. The panel's Observer status cannot attest to the separate local Executor.
