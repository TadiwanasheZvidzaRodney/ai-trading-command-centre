# Decision-grade market data snapshots and execution quotes

This document defines how market data is validated, snapshotted, and approved for
execution, analysis, and AI interpretation under Sprint 3.

## Core Rules

1. **No Client-Selected Execution Prices:** Fills, trigger evaluations, and position
   closures never accept execution prices or quotes from HTTP request bodies. Execution
   prices are determined strictly on the server using verified market data quotes.
2. **Freshness & Age Thresholds:**
   - Execution quotes must be observed and fetched within `PAPER_QUOTE_MAX_AGE_SECONDS` (120s).
   - Quotes with future timestamps, excessive clock skew (> 5s), inverted spreads (ask < bid),
     or inconsistent midpoints are rejected.
   - Closed candle snapshots older than twice their timeframe period are marked stale.
3. **Quality & Proxy Boundaries:**
   - Proxy feeds (such as COMEX Gold futures `GC=F` standing in for spot `XAU/USD`) and delayed
     quotes are rejected for paper order fills and trigger evaluations.
   - Proxies are labeled transparently in snapshots and analysis reports, and marked as
     **not decision-ready**.
4. **Closed Bars Only for Decision Analysis:**
   - Indicators, market structure, candlestick patterns, and Copilot analysis operate strictly
     on closed bars.
   - Forming or incomplete candles are excluded from analysis snapshots and recorded in
     `excludedCandles`.
5. **Content-Addressed Immutability:**
   - Every closed-candle snapshot is content-addressed via a SHA-256 hash across its policy version,
     symbol, timeframe, lookback, provider, quality, and closed bars.
   - Both the visual analysis UI and Copilot evidence link directly to this snapshot hash.
