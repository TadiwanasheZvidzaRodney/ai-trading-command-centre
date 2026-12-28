# Milestone 10.2 — strategy benchmarking and sensitivity analysis

This is an offline research workflow and does not transmit data, place orders, or change the live Observer. The previous milestone's frozen policy remains the baseline: one tick below the structural floor, 2R target, 48 M5 intervals to expiry.

## Run a predeclared benchmark

1. Export each historical window with ATC_Research v1.01 as described in [tick simulation](mt5-atc001-tick-simulation.md). Preserve each complete set of four CSVs in a private folder. For 30, 90 or 180 days, use bounded chunks (the EA caps each export at five million ticks by default), nonoverlapping UTC manifest intervals, consistent symbol/tick size and independently verified broker clock mapping. Do not assume one offset spans a DST change.
2. Copy `mt5/Fixtures/research-benchmark.example.json` to a private plan. Set `splitUtc` (Unix seconds, UTC M5 boundary) **before** evaluating results. The example is an illustrative retrospective split, not a prospective validation. Configure verified evidence or leave it null. Do not use the example costs as broker facts.
3. Execute from the repo root:

```sh
node scripts/benchmark-atc001-research.mjs /private/plan.json /private/new-report.json /private/run1 /private/run2
```

One to 64 runs are supported; a new report path is required. The tool replays the same canonical-parity-checked data for each scenario, verifies source fingerprints remain unchanged across replays, and writes private JSON. It does not automatically acquire broker data. Contiguous declared intervals are not proof of uninterrupted observed tick history.

## Fixed research grid

| Scenario                   | Change from baseline                                        |
| -------------------------- | ----------------------------------------------------------- |
| Baseline                   | Frozen stop/target and explicit plan execution assumptions  |
| Tight / wide spread filter | Half / double allowed recorded spread (bounded)             |
| Slippage stress            | Two additional adverse ticks (bounded)                      |
| Commission stress          | Double assumed commission plus 0.05 per ounce               |
| Latency stress             | Additional 750 ms (bounded below 5 minutes)                 |
| Wider stop buffer          | Three ticks below structural floor                          |
| Target 1R / 3R             | One / three initial-risk multiples, rounded up to tick grid |

Alternatives vary one factor at a time, are always exploratory and never inherit verified cost evidence. Spread filter changes eligibility, not historical bid/ask quotes. No scenario is selected or optimized on holdout outcomes.

## Evaluation and gates

- Train signals end 4 hours 5 minutes before the split, allowing frozen maximum horizon plus one M5 gap. Holdout starts at the split. Each partition and chunk gets an independent hypothetical ledger; a closed train trade cannot cross holdout. Boundary gaps can cause unresolved results, which are counted but not fabricated.
- Group per strategy, fixed UTC session bucket and causal regime. Regime uses only the preceding 48 contiguous closed M5 bars: recent 24-close directional efficiency (absolute net move / path, threshold 0.35), recent vs prior 24 aggregate high-low ranges (ratios above 1.5 or below 0.67). A gap or inadequate history yields unknown. These labels are descriptive, not entry filters.
- Report 30/90/180-day trailing declared range coverage; metrics are null when the requested range is missing. Available horizon metrics are partitioned baseline slices, not continuous independent portfolios. Sample length and actual first/last observed tick times are explicit.
- Default screening requires a strict baseline, all four evidence types, contiguous declared ranges, at least 30 observed calendar days, at least 30 completed eligible trades in each partition, positive expectancy, profit factor at least 1.2, realized drawdown at most 10R, and unresolved fraction no higher than 5%. Unverified eligibility fails the screen. Undefined metrics cannot pass. The thresholds are engineering defaults, not universal statistical proof.
- Only baseline can pass the research screen. A passing screen is **not** an approval for real or demo automated execution. Retrospective holdout is not an unseen prospective test; longer samples, independent data review and forward validation remain separate gates.

Reports may include historical price data and user-supplied evidence. Keep them private; never commit raw exports, configs with private evidence, or generated reports.
