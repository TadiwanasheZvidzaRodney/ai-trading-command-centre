# AI Trading Command Centre — Current Status

**Last updated:** 2026-11-20

## Scope

Single-user trading research and paper-trading workspace for XAU/USD, EUR/USD
and GBP/USD. Live broker execution is not implemented and remains disabled by
configuration.

## Verified baseline

The following suites passed on the current checkout after the runtime-wiring
changes described below:

- `npm run lint` — 0 errors, 48 warnings
- `npm run typecheck` — all workspaces pass
- `npm test` — 61 files, 692 tests passed (one optional replica-set integration suite skipped unless configured)
- `npm run build` — API bundle plus 16 static Next.js routes

These results verify the automated suite; they do not by themselves establish
that every product workflow is complete. See `docs/implementation-plan.md` and
the functional-completion programme below for the remaining work.

## Functional-completion programme

The earlier "all phases complete" assessment overstated readiness. A
dependency-ordered programme is now in progress to close functional gaps before
another broad hardening pass:

1. **Runtime wiring and API contracts** — complete
2. **One financial/accounting model** — complete for new records; legacy migration outstanding
3. **Coherent, decision-grade data snapshots** — complete
4. **Authoritative risk decisions on every supported exposure change** — complete
5. **Atomic lifecycle, concurrency and migrations** — implemented; commit-failure drills outstanding
6. Complete paper-order execution
7. Research-to-journal workflow
8. Reproducible historical validation
9. Whole-product acceptance and truthful handover

## Completed in the current programme

### Coherent, decision-grade data snapshots

- Server-side execution pricing: removed client-supplied `currentBid`, `currentAsk`,
  `closePrice`, and evaluation quotes from paper trading endpoints. All fills, stops,
  and manual closes execute strictly against verified server quotes.
- Quote policy gate: strict validation (`assessPaperQuote`) enforcing 120s max age,
  positive non-inverted spreads, consistent midpoints, and rejecting proxy/delayed feeds.
- Unified closed-bar snapshots: introduced `createClosedCandleSnapshot` producing content-addressed
  (`inputHash`) closed-bar datasets excluding incomplete/forming bars.
- Technical analysis route and Copilot evidence assembly now consume the unified snapshot service.
- Transparent limitations: proxy feeds and stale snapshots are explicitly flagged as
  not decision-ready in the analysis view and Copilot reports.
- See `docs/data-snapshots.md` for policy and validation contracts.

### Authoritative risk decisions

- Market orders are sized and gated at server quote-derived entry prices;
  per-trade and pending/open risk reserve round-trip commissions.
- Limit orders reserve exposure when created, and fills require the server quote
  to reach the limit before a fresh risk decision at the actual fill.
- Pending order stop/target/quantity edits are revalidated against current
  server quotes, account equity, open positions, other pending risk, kill switch
  and economic calendar before update.
- Risk previews reject client-supplied balances or existing exposures and use
  persisted server account state.
- Missing calendar data or stale position valuation blocks new exposure.
- Position sizing rounds down to the supported lot step; unsupported explicit
  quantities fail closed.
- See `docs/risk-decisions.md` for current risk-decision semantics.

### Atomic lifecycle, concurrency and migrations

- Local MongoDB is configured as a single-node replica set. Startup waits for
  and requires a writable primary; paper operations fail clearly on standalone
  MongoDB rather than dropping transaction guarantees.
- Paper create/fill/modify/cancel/close/kill-switch/reset operations use MongoDB
  transactions serialized through a shared account guard document.
- Fill positions and closed trades use deterministic IDs and unique indexes;
  completed create/fill/close/cancel retries return their persisted outcome.
- Reset now removes paper orders, positions and trades in one transaction.
- A repeatable migration tags legacy records without changing historical money
  values. Duplicate lifecycle keys block index startup for operator review.
- A disposable MongoDB 8 replica set passed the optional integration test for
  concurrent create retries, close retries and limit-fill races.
- See `docs/paper-lifecycle.md`. Commit-uncertainty and process-kill failure
  injection remain operational acceptance work.

### Runtime wiring and API contracts

- Copilot analysis is now constructed and registered during normal API startup
  instead of only when a caller injects a service.
- A runtime adapter collects evidence from market data, technical analysis, the
  economic calendar and news, then persists reports to `copilot_analyses` and
  serves history from that collection.
- `AI_PROVIDER` values now match implemented providers: `disabled`, `ollama`,
  `gemini` and `openai-compatible`. The OpenAI-compatible chat-completions
  provider is implemented, and configuration validation requires its base URL.
- Facts-only reports work without a model and are reported honestly through
  `/health/providers`. Configured but untested providers are marked degraded
  until a model analysis succeeds; error timestamps reflect actual failures.
- Provider requests honor `AI_TIMEOUT_MS`, and Ollama receives temperature
  through its supported `options` payload.
- Technical analysis, structure and pattern hooks now unwrap the shared API
  envelope once; lookback is shared between candles, indicators, structure and
  patterns.
- Client analytics types match the server's nullable `profitFactor`, and the
  journal components render zero-trade, all-winning, all-losing and breakeven
  accounts without throwing.
- Shared API envelope and error schemas live in `packages/shared`.
- Regression coverage includes startup without an injected Copilot service,
  provider selection and fallback, mocked Mongo history queries, API client and
  hook contracts, and server-rendered nullable analytics states. These are not
  browser end-to-end or real-database tests.

## Not yet established

- Audited reconciliation/migration of legacy stored financial records.
- Commit-uncertainty and process-kill failure injection for lifecycle recovery.
- Complete limit-order lifecycle and scheduler recovery semantics.
- Walk-forward validation and replay from immutable datasets.
- Browser end-to-end tests and real-MongoDB failure-injection coverage.

Incorrect behaviour in retained financial workflows is not waived as a
"limitation"; those items remain required before further hardening.

## Shared financial/accounting model

- API paper trading, the reusable paper engine and backtests now share
  `packages/shared/src/accounting.ts`.
- Fixed duplicate slippage deductions, missing entry commissions in backtest
  net results, and lots being treated as units in the reusable paper engine.
- Cash and marked equity are separate. Entry commissions debit cash at fill;
  daily cash P&L books fees on the execution's UTC date.
- Initial fill-based risk is frozen for R; return percentages use net P&L.
- Shared metrics provide exact win/loss/breakeven counts and consistent nullable
  profit factor, zero R and high-water-mark drawdown semantics.
- Journal counts no longer classify breakeven trades as losses, and negative
  monetary values retain their sign.
- Versioned new records and backtest hashes distinguish corrected results from
  legacy data. Legacy values remain unchanged and visibly flagged.
- Cross-engine golden tests reconcile long and short trades for every supported
  instrument, fees, balances and equity. See `docs/accounting-model.md` for
  definitions, legacy handling and remaining data/persistence limitations.
