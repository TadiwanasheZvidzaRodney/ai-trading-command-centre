# Milestone 11.1 — Demo Executor shadow foundation

This is an observation-only component. ATC_Executor is a distinct EA, with no trade API, order requests, network credentials, HTTP endpoint, entry sizing or broker management capability. Even if every local check is good it records a blocked decision: research qualification unresolved. Do not enable Algo Trading for this EA. The existing Observer, tester EA, prospective registration and research artifacts are unaffected.

## Installation and local opt-in

Compile ATC_Executor.mq5 with the ATC includes in MetaEditor. Refresh Navigator and open a **separate** XAUUSD M5 bid chart; do not replace the Observer on H1. Attach ATC_Executor manually only on the designated demo account. Set EnableShadowObservation=true, exact demo login/server, expected broker symbol, a new non-personal SessionTag, and independently checked broker UTC offset and validity interval. The validity bounds are UTC, not broker wall time. Do not use the example/default sentinel offset; the EA refuses invalid configuration. Spread is measured in broker tick-size units, not points. The local quote-age check depends on the actual desktop UTC clock; a supplied offset interval is not independent proof. If it expires, no candidate can pass local checks; detach or review it. A changed account binding removes the EA. Use a new unique session tag after restart. No older setups are replayed on attachment.

The EA requires a contiguous, valid 121-bar closed M5 window entirely inside the supplied offset interval. On missed bars, invalid history or gaps it records a gap and does not replay missed signals. It logs each completed scan and any cup breakout or retest candidate to the terminal's MQL5/Files/ATC-Shadow-<tag>.csv. No account identifiers or credentials are included. It refuses to overwrite previous journals. Inspect logs locally:

    node scripts/verify-atc-shadow.mjs JOURNAL.csv [JOURNAL.csv...]

Keep one shadow EA per account and symbol; the verifier rejects duplicate candidate IDs across supplied journals. An empty audit means no evidence, not success. Audit is a local structural check, not authentication of the source or broker execution.

## Safety acceptance

Native drills exercise the exact pure MQL guard for disabled state, real or contest account, binding failure, disconnect, absent/expired clock evidence, invalid/stale/future quote, spread, existing exposure, history gaps and the unconditional research block. Run the dedicated CI step and MetaEditor compile. Live shadow verification is separate: manual opt-in on demo, fresh scan, disconnect/recovery, gap handling, no orders, no positions changed, restart with fresh tag, audit consistency. Keep all research qualification and 30-day prospective gates open.

## Explicitly deferred

Live shadow observations still need to be collected and independently reviewed. Verified calendar and session policy, approved strategy digest, daily loss and exposure caps, account-currency cost-aware sizing, broker stop validation, persistent reconciliation, protective order and emergency drills are later prerequisites. Do not add order submission, live account support or an order endpoint until separately approved and all prerequisites pass.
