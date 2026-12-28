# Milestone 10.1 — historical tick execution simulation

Research only. The Observer remains unchanged. The Research EA is tester-only, never opens orders or calls HTTP, and the offline simulator does not connect to the trading account or production database.

## Export and replay

1. Compile ATC_Research in MetaEditor; use a single XAUUSD M5 Strategy Tester run, Every tick based on real ticks, without optimization. Select the broker symbol and a bounded historical clock mapping; enable ExportResearchTicks and leave MaxResearchTicks at its default 5 million. Never infer historical clock mapping from today's offset.
2. After normal completion, preserve the bars, events, ticks and run CSVs from the same tester agent's MQL5/Files directory in a new private directory. The manifest must show version ATC-RESEARCH/1.1, reason 1, failed 0, and tick export enabled. Do not publish account data or raw broker history.
3. Copy mt5/Fixtures/research-simulation.example.json to a private config file. The example uses illustrative costs and is deliberately exploratory. For strict runs, document independently verified historical UTC mapping, real-tick coverage (including tester fallback checks), and round-trip USD/ounce costs; provide a complete archived calendar with UTC-second startUtc (inclusive), endUtc (exclusive), source, complete:true, and events (timeUtc, currency, impact: low/medium/high). Use explicit null for absent evidence. Never claim missing evidence is verified.
4. Execute from the repository root:

```sh
node scripts/simulate-atc001-research.mjs /private/run /private/config.json /private/new-report.json
```

The report path must not already exist. All four CSVs are fingerprinted; closed bars and detector events must match the canonical detector, and anchor bid/ask/time must match the tick stream. The verifier rejects incomplete counts, out-of-order/crossed/off-grid ticks, and missing anchors.

## Frozen policy

- Compare breakout, retest and breakout20 independently, one hypothetical active position per kind. Only real, adjacent first observed entry-bar ticks are eligible; entry delay and spread limits are explicit.
- Long entry at recorded ask plus adverse slippage; protective stop one tick below structural floor; target twice initial risk above entry. Exit on recorded bid, never optimistic target price improvement; adverse slippage and round-trip commission deducted. Expire after 48 M5 intervals from confirmation. If a tick gap exceeds the configured maximum while pending/open, or coverage ends before exit, mark unresolved, never fabricate a close.
- Strict mode blocks unverified entries, including incomplete calendar coverage. Known high-impact USD news blackouts block even exploratory entries. Exploratory results with missing evidence cannot count toward eligible metrics.
- Report opportunity/closed/skipped/unresolved counts, realized net R, expectancy, profit factor, realized drawdown and losing streak by independent strategy and fixed UTC buckets. Null means unavailable/undefined, not zero. No combined portfolio or mark-to-market equity is implied.

## Release gate

Unit tests and detector parity are required in CI. MetaEditor compile and a completed real-tick export/replay are separate integration checks. No profitability or live-readiness claim follows from a passing test, a short historical sample, or exploratory results. Independent out-of-sample evaluation, verified costs/calendar and historical offset evidence remain mandatory before any strategy selection. No production or live-execution change is authorized by this milestone.
