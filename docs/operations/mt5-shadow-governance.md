# Milestone 11.5 — Shadow execution governance

This is monitoring and review, not permission to trade. The server and local Executor remain independent. The local EA does not consume or enforce server risk thresholds and cannot place or modify orders.

## Policy ATC-GOVERNANCE/1

These are provisional engineering limits, not recommendations or verified strategy settings:

- 2% observed equity decline from the first available same-day equity sample (CAT, UTC+2).
- 5% decline from the highest equity observed since governance monitoring began, across day and stream changes.
- Three consecutive fully reconciled closed net losses (profit, commissions, fees and swap; partial closures are not counted as distinct trades). Zero net breaks the streak. Existing broker-time ledger order is used; historical offset ambiguity remains an open qualification issue.
- A 30-minute cooldown starts when the newest closed loss is first observed, including on initial monitoring. Duplicate observations do not extend it. It is not derived from an unverified broker wall clock.
- Weekdays 08:00–11:00 London or New York local time, DST-aware, and configured high-impact USD calendar blackout. Stale, incomplete or unavailable calendar blocks.
- Any existing position or nonzero reserved margin blocks review scenarios. Pending orders remain unverified at the server.

Equity comparisons are exact fixed-point arithmetic. The first observed sample is not opening-of-day equity, sampling may miss intraday peaks/losses, and deposits/withdrawals may distort equity comparisons; this is NOT exact daily realised P&L or maximum drawdown. No P&L claim is verified. Loss streaks are unavailable unless the complete bounded account ledger reconciles against the current snapshot. No inferred loss streak on partial ledger.

## Persistent state, notifications and ownership

POST /api/v1/mt5/devices/:id/governance accepts only an empty object from the session owner (CSRF and no-store). This is a monitoring evaluation, not a read-only GET: it may persist a baseline, equity peak, cooldown or permanent lock. A current authenticated Observer quote and same-generation journal are required. State uses the existing owner-bound account hash, not stream or device ID; database compare-and-replace prevents races and older/conflicting observations. Repeated observations do not extend cooldown or reset locks. Day rollover and later equity recovery never clear a hard lock. No reset API is provided. Storage failure or conflict blocks evaluation; it cannot authorize anything. Only the fixed policy and aggregated evidence are returned, never raw account identifiers.

The MT5 Execution control panel evaluates every 30 seconds while open. The existing inbox worker evaluates registered owners' devices every 30 seconds when enabled, with persistent deduplicated risk notices for locks and active cooldown through the existing delivery pipeline. This is not uninterrupted monitoring if the scheduler, API or Observer is unavailable. Notice delivery in production and real account history still need verification.

## Separate local emergency lock

The updated EA retains its previous unconditional research block and terminal emergency halt. It now writes a terminal global variable and local file marker scoped to the demo login (conservative across server names), prior to emergency removal. A manual LatchEmergencyLock input can create the same lock when the normal demo initialisation prerequisites are valid. Either marker prevents a new session tag or normal terminal restart from resuming observation; no automatic unlock exists. Do not delete markers to bypass review. Persistence failure is logged and requires review; disk/global storage loss or a new terminal installation cannot guarantee the local latch. Local login is not uploaded. The updated EA is compiled in isolated staging; do not replace or attach it in the running terminal until separate verification.

## Acceptance

Run governance model and API ownership tests, UI schema/view tests, existing calendar/ledger tests, native restart guard and lifecycle drills, MetaEditor compilation, workspace typecheck/lint and complete CI. Verify actual daily accounting, continuous sampling and cash-flow treatment, broker-time chronology, durable DB lock persistence, server-to-terminal enforcement, real local marker persistence, calendar and notification delivery during a dedicated demo session. All research qualification, broker protection and execution gates remain open.
