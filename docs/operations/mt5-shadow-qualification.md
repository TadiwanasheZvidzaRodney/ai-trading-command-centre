# Milestone 11.6 — integrated shadow qualification

Execution remains disabled. Local evidence is **not qualified**, even with all
available checks passing. None of the following tools submits or modifies orders,
enables execution, resets a safety lock, or sends a credential.

## Historical and forward evidence

Use the existing archive report, benchmark report and original frozen prospective
registration. Do not alter the dates or replace a failed run with favourable
parameters. The collector validates the archive schedule and streams every
source file through SHA-256, compares the archive and benchmark hashes, and
validates the prospective registration against the current strategy fingerprint.

    node scripts/collect-atc-qualification.mjs ARCHIVE.json BENCHMARK.json REGISTRATION.json ARCHIVE_DIR NEW_OUTPUT.json [BROKER.csv|-] [SHADOW.csv...]

Keep raw exports and generated evidence outside the repository. The new output
must not exist; the collector creates it with private permissions. Import the
JSON under MT5 → Execution Control → Qualification and evidence. It remains
in that view only; it is neither uploaded nor persisted. It is not a signed,
account-bound, or independently authenticated attestation.

The existing 180-day provisional archive is exploratory: 18 chunks,
58,037,588 ticks, approximately 177.92 days from first to last exported tick.
All 72 archive/benchmark source hashes were reverified on 2026-12-29. The
breakout, retest and breakout20 screens were not qualified. Independent tick
coverage, historical clock, costs and news evidence remain open.
The original 30-day registration begins 2026-12-28 22:00 UTC and ends
2027-01-27 22:00 UTC (29 Dec to 28 Jan, midnight CAT). At the end, evaluate
the frozen prospective criteria, not merely elapsed time; an independent
registration timestamp is still missing.

## Read-only broker reference

Compile Scripts/ATC_Verify_Qualification.mq5 in MetaEditor and refresh the
MT5 Navigator. Run on a connected XAUUSD demo chart, with ConfirmReadOnlyDemo
true and the independently checked current broker UTC offset in minutes.
The script checks fresh quote and account identity stability, reports exposure
counts, compares the minimum-lot hypothetical stop-loss calculation with the
terminal's OrderCalcProfit and estimates margin with OrderCalcMargin. It also
runs 18 synthetic lifecycle drills. It emits an anonymous CSV in MQL5/Files
when successful. No open/close/modify trade calls are used. A hypothetical
price loss or margin reference does not prove commissions, slippage, fills,
or trade protection. Do not run on a live-money account.

Optionally supply the broker CSV and shadow audit CSVs to the collector.
Shadow journal validation is not authentication; a missing file or a halt
must never be interpreted as a successful forward evaluation.

## Remaining qualification gates

* Actual 30-day prospective evaluation; independently sourced costs, news,
  tick provenance and historical offset validation.
* Native broker reference and terminal-side persistent lock/restart evidence.
* Real shadow audit, actual broker protection and complete daily P&L evidence.
* Production account-scoped persistence and enforcement across boundaries;
  isolated MongoDB tests only verify the implementation with synthetic data.
* Actual production governance notification delivery and duplicate suppression.

Reference and development tests cannot substitute for the missing evidence.
Never induce losses, submit trades, clear a lock or disrupt a working Observer
merely to manufacture passing test evidence.
