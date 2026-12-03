# Copilot historical directional evaluation

`POST /api/v1/copilot/evaluation` produces a deterministic replay from stored
Copilot analysis documents and candle history returned by the configured
`MarketDataService`. The request accepts:

```json
{
  "instrument": "EUR/USD",
  "timeframe": "1h",
  "spreadPips": 1,
  "slippagePips": 0.5,
  "commissionPerLot": 3,
  "limit": 500
}
```

Prices and scenario records are not accepted from the client. The route reads
records from `copilot_analyses`; it does not persist or rewrite old documents.
The response contains aggregate and per-signal outcomes, sample counts,
split-level results, and counts of excluded records. It does not expose report
text. Completion is logged with instrument/timeframe, provider, aggregate sample
counts, failure counts, and evidence status; scenario text and record IDs are
not logged.

## What is measured

The current Copilot persistence contract has a structured
`evidence_strength.direction` (`bullish`, `bearish`, or `neutral`) and
timestamped source snapshot provenance. It does **not** persist structured
AI-generated scenario targets, invalidation levels, or forecast horizons.
Accordingly, this endpoint evaluates only the saved directional evidence
label. It does not parse or score report prose, targets, invalidations, or
forecast probabilities.

Each bullish/bearish label is replayed at a fixed one-closed-candle horizon:

1. The availability time is the latest of report generation, Mongo record
   creation, and the source snapshot's closed-candle `asOf`.
2. The signal can only use the first market candle whose open timestamp is
   strictly later than that availability time.
3. Entry is at that candle's open and exit at its close. The candle must be
   explicitly marked complete and its timeframe must have elapsed at the
   evaluation time. Bars generated before the report became available are
   never reused as signals.
4. Results use one standard lot, the request's assumed full spread in pips,
   slippage in pips per fill, and USD commission per lot per side. These are
   explicit assumptions, not historical broker fills. Contract defaults are
   application assumptions and are not broker-verified.

Directional records are ordered chronologically and assigned to
development/validation/out-of-sample partitions at 60/20/20 percent. This is
a retrospective fixed-rule replay, not walk-forward model training or parameter
optimization. The final partition is called out of sample, but the system cannot
establish that the rule was pre-registered or prospectively validated.
Identical source snapshot hashes are counted once.

The `packages/backtesting` engine evaluates its own strategy rules and is not
used to generate these Copilot signals. This evaluator replays persisted
direction labels and reuses the shared fill-price accounting helpers instead
of substituting a technical strategy for a historical Copilot record.

## Exclusions and evidence limits

Reports with missing or inconsistent provenance, non-decision-ready or stale
snapshots, delayed/proxy sources, unexpected gaps, future timestamps, or
unsuitable market data are not scored. A future, incomplete, or completeness-
unspecified outcome candle is excluded rather than treated as a result.
Missing future bars, duplicate bars, stale retrieval, and sparse coverage are
reported as failures/limitations. Historical coverage may be limited by the
selected provider's lookback or quota; incomplete coverage is not silently
filled or replaced.

Fewer than 30 valid out-of-sample outcomes, or less than 80% coverage of
non-neutral stored records, remains `insufficient-evidence`. Even with larger valid
samples, the endpoint marks results `descriptive-only`; it makes no
historical-profitability or forecast-calibration claim. Evidence-strength is
qualitative, and this replay does not establish a profitable strategy or
predict future results.

Automated tests supply mock stored records and mock `MarketDataService`
responses only. They do not call market providers or verify live access,
provider provenance, data rights, or historical profitability.
