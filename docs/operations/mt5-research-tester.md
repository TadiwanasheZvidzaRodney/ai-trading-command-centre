# Milestone 10 — ATC-001 Strategy Tester (signal parity first)

This separate, tester-only EA never sends orders or HTTP requests and never reads Observer credentials. It refuses an ordinary chart, optimization runs, non-M5 charts, non-bid chart basis, a different symbol or missing broker offset bounds. Keep the existing Observer running unchanged. This milestone does not enable trading or establish profitability.

## Compile and run

1. Copy `mt5/Experts/ATC_Research.mq5` and `mt5/Include/ATC/Research/ATC001.mqh` into the corresponding terminal MQL5 folders. Compile in MetaEditor; require zero errors and warnings. Note build and commit.
2. Open Strategy Tester (Ctrl+R). Select ATC_Research, the exact broker gold symbol and M5, **Every tick based on real ticks**, no optimization. Pick a period that lies entirely within independently verified broker UTC-offset dates. Record the selected model, terminal build, symbol, date range and tester journal's real-tick/generation diagnostics; do not label generated or absent ticks as real.
3. Set ExpectedSymbol to the exact broker symbol and BrokerUtcOffsetMinutes to the independently confirmed broker offset. OffsetValidFrom/Until are broker-wall-clock bounds, not UTC; until is exclusive. Use separate runs across offset changes. Do not infer old offsets from today's tick.
4. Start the test. The first observed tick in each new M5 candle reads the previous closed bid bar. Up to 120 preceding observed bars form warm-up. Missing intervals reset detector state; no fabricated candles. No positions will be opened, and zero trades is expected. Save the two output CSVs from the tester agent's MQL5/Files sandbox, not the live terminal sandbox. Each single run overwrites its own filenames; copy them to a uniquely named private folder before running again. Record the tester journal and settings with them. An incomplete or stopped run is not a completed test.
5. Run from the repository using Node 24:

   ```sh
   node scripts/verify-atc001-research.mjs /private/run/ATC-Research-bars.csv /private/run/ATC-Research-events.csv
   ```

The verifier checks ordering, UTC alignment, OHLC, tick timing and every emitted event against the existing API's rolling scan over the **same exported bars**. It compares event order, kind, reason, rim/handle levels, signal and pivot times, context, retracement and band. A mismatch blocks promotion. An output with no setups establishes no setup occurrence; extend the independently verified date sample to cover breakout/retest/rejection examples. Compare a sample of exported OHLC to the broker export and Command Centre on exactly the same source/window before claiming cross-feed parity.

## Exports and interpretation

- Bars CSV: UTC open seconds, OHLC, first observed tester tick UTC milliseconds, bid/ask and whether the current bar is adjacent to the closed bar. A non-adjacent tick is not an immediate entry quote. The tester records its first observed tick, not a guaranteed executable fill.
- Events CSV: UTC close seconds, kind, reason, left/right/confirmation/origin times (zero means absent), context, rim, floor, retracement (-1 means absent), band. Includes rejected candidates, benchmark events and retest expiry. Audit events are unfiltered observations, not broker orders or eligible alerts. The API's calendar, freshness and duplicate-kind gates are not reproduced by this detector.
- No independent historical news feed, commission, slippage, delay, session statistics, or tick-level exit simulation is claimed. Signal parity must pass before comparing hypothetical fill outcomes. Next add an explicit historically covered calendar and tick-level entry/exit evaluator with conservative costs; keep unsupported windows excluded. Do not interpret the MT5 report's zero trades as a performance test.
- Broker ticks, exports and private tester logs stay outside Git. Commit synthetic fixtures and sanitized findings only.

## Regression gate

The native C++ adapter compiles the same pure MQL5 include (no duplicate detector) and compares it to the TypeScript canonical `scan` on synthetic cup/breakout/retest, deep handle, missed retest, gap and seeded varied-price datasets. Run:

```sh
g++ -std=c++17 -Wall -Wextra -Werror mt5/Tests/research.cpp -o /tmp/atc-research-parity
node scripts/verify-atc001-research.mjs --native /tmp/atc-research-parity
```

This does not replace MetaEditor compilation or a broker real-tick Strategy Tester run. The outstanding Milestone 9.5 production duplicate audit, OHLC accuracy, full restart, journal reconciliation and session stability remain independent acceptance gates before any future demo execution.
