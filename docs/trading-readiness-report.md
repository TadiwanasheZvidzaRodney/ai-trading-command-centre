# Trading readiness report

**Assessment date:** 2026-12-05

**Scope:** Local research-assisted manual trading and possible future automated
execution, for XAU/USD, EUR/USD and GBP/USD.

## Implementation update — 2026-12-05

The original assessment below is a point-in-time record; its database counts
have not been rechecked. Subsequent hardening adds global-event visibility while
keeping uncertain calendar coverage fail-closed, stores bounded candle inputs
and assumptions for new backtests, corrects modeled bid/ask exit triggers, and
adds paper scheduler status and transaction/recovery tests. Old backtest engine
results are downgraded rather than rewritten. Exact replay is not available:
strategy implementation and dependency identity are not yet verifiable. See
[accounting model](accounting-model.md).

On December 5 a bounded check returned stale OANDA practice quotes for all three
instruments and 200 Twelve Data hourly candles each. The model was not called
because quote freshness failed. Calendar completeness, data licensing and quota
remain unverified. The paper scheduler remains disabled pending those safety and
recovery checks. A disposable replica-set test verified application-process
termination before a paper-order commit and a subsequent retry. A separate
single-node MongoDB crash/restart test verified rollback before commit and
retry while preserving committed history. A synchronized competing-order test
observed an account-guard conflict and retry, with the correlation gate rejecting
the second order. An injected unknown commit result after a successful commit
also exercised driver and idempotent application retries. Repeated post-commit
errors exhausted a bounded driver retry window, after which the service
reconciled the already committed order and a fresh-client retry found no
duplicate. A separate test dropped a successful commit response through an
owned loopback proxy after independently confirming the writes, then verified
recovery and idempotent retry. Replica-set failover and recovery when the final
outcome cannot be reconciled remain unverified.
A separate disposable single-node MongoDB test killed a test API during a
scheduler evaluation blocked at a synthetic quote provider, restarted it with a
current synthetic quote, and confirmed no invented downtime fill and one later
target close. It also killed the process after close-transaction writes were
acknowledged but before commit, verifying rollback and later recovery. It did
not use the production entrypoint or live data, or test ambiguous close commits.
The [provider evaluation](provider-evaluation.md) and
[paper lifecycle](paper-lifecycle.md) record the limits.

An isolated MongoDB document restore test preserved BSON dates and identifiers.
A separate disposable, quiescent `mongodump`/`mongorestore` test preserved
representative data, indexes, validators and collection options. It does not
verify an encrypted production backup or a concurrent point-in-time snapshot.
A separate synthetic private-library directory copy preserved source text,
review and owner isolation. The private library needs separate protected backups. See
[backup and recovery](operations/backup-recovery.md). Local session
authentication and the private library still require the user's interactive
setup; no password was requested or stored by the assistant. PDF and image
uploads are disabled until aggregate extraction resource containment is
verified; text, CSV and existing documents remain available once the library is
enabled. No strategy has been established as profitable and real broker
execution remains disabled.

## Executive summary

The application can help organize market research, but neither a working data
connection nor an AI-generated setup establishes a profitable trading strategy.
The local database contains **no recorded paper trades or backtest runs**, so
there is no local performance record from which to assess whether a strategy
has made or lost money. This does not say whether anyone has traded or earned
money outside this application.

For **manual trading**, the app can be used as a research aid, subject to checking
source freshness, economic events, model output and broker conditions independently.
The last recorded end-to-end live check succeeded on 2026-12-02, but that is not
proof that the feeds are available or accurate now. At that check the calendar was
incomplete, so the resulting report was explicitly limited.

For **automated real-money trading**, the application does not implement live
broker order execution. It deliberately refuses to start with live trading
enabled. Adding a key or receiving a buy/sell scenario does not change that.
Live execution was excluded from the agreed research scope and would require a
separate design, authorization and release process.

The most important distinction is:

1. **Can the software retrieve data and produce a report?** It did so in a
   point-in-time check.
2. **Can a strategy perform after realistic costs and losses?** Unknown; the
   local database has no paper trades or backtests.
3. **Can the application place real orders?** No, not in the current implementation.

## Evidence and limits of this assessment

On 2026-12-05, read-only local checks showed:

| Item | Observation |
| --- | --- |
| API and database | The local API health endpoint returned healthy and reported database connectivity. This does not prove external providers are healthy. |
| Web interface | No listener was observed on local port 3001 during the check. It may be started separately; this is a point-in-time observation. |
| Configuration | The running API reported research mode, OANDA quotes, Twelve Data candles and an OpenAI-compatible provider. Live execution, authentication, the paper scheduler and the private library were disabled. |
| Stored activity | The local `atc` database contained 0 paper orders, 0 paper positions, 0 paper trades, 0 backtest runs and 3 saved Copilot analyses. Counts do not establish the quality or outcomes of analyses and exclude external accounts and other databases. |

With permission, only aggregate local record counts were inspected; individual
reports, trades and private notes were not included. No live provider requests
were made for this assessment. The saved 2026-12-02 provider observations and
their limitations are documented in the [provider evaluation](provider-evaluation.md).
The relevant application rules are documented in the
[risk decision policy](risk-decisions.md).

## 1. Why the app has not demonstrated an earning strategy

### No completed local paper trades or backtests

Paper trades and backtests are separate tools:

- **Backtesting** simulates explicit rules against historical prices. Results
  depend on data quality, rules, execution assumptions, selected period and
  costs; trying many variants can create misleading results through overfitting.
- **Paper trading** records simulated orders and outcomes going forward. It can
  exercise the workflow under current conditions, but simulated fills and
  trader behavior still differ from real money.

There are no local runs of either to evaluate. Consequently, the app cannot
currently answer questions such as net expectancy after costs, drawdown,
performance across market regimes or whether results persist on unseen data.
Tests of software behavior are valuable but are **not** tests of market
profitability.

### AI interpretation is not a measured trading edge

The Copilot assembles structured quote, indicator, market-structure, news-theme
and calendar evidence before requesting a narrative. The model may make
mistakes, present plausible but unsupported levels or fail to follow its
instructions. Users must verify the proposed entry, invalidation, target,
economic context and costs rather than treating the narrative as an order.
The evidence construction and fail-closed data checks are in
[Copilot service](../apps/api/src/copilot/service.ts).

The displayed **low/medium/high label describes evidence strength, not the
probability of a profitable trade**. The current rubric can produce low or
medium; high is unavailable because independent directional confirmation has
not been verified. Technical indicators from the same candles are not
independent forecasts. The exact rules are in
[risk decisions](risk-decisions.md#research-evidence-strength).

The app's historical Copilot replay scores a saved *direction label* over one
closed bar, not a complete AI-proposed trade with its original entry, stop,
target and holding period. It includes assumed costs, but its chronological
splits are retrospective rather than prospective walk-forward validation. It
reports insufficient evidence below 30 valid out-of-sample outcomes or 80%
coverage; meeting those minimums still yields a descriptive result, not proof of
profitability. See [historical evaluation](copilot-historical-evaluation.md).

### Trading costs and execution differences are not yet established

Before comparing performance to a real account, independently check the intended
broker's instrument mapping, lot and contract specifications, minimum size,
leverage and margin, bid/ask spread, commission, financing or overnight charges,
slippage, market hours and applicable currency conversion. Defaults and simulated
fills are assumptions, not verified account terms. A gross winning result can
become a net loss after costs; leverage can magnify losses as well as gains.

## 2. Market information: useful, but not fully verified

### Quotes and candles

On 2026-12-02, the configured OANDA **practice** account returned quotes and
Twelve Data returned 200 hourly candles for each supported instrument. An
EUR/USD Copilot request used `gpt-4o-mini` without fallback. These are historical
observations only; other timeframes, ongoing availability, account entitlements,
delays, data licensing and comparison with the intended execution venue remain
unverified. See [provider evaluation](provider-evaluation.md).

The application rejects Copilot analysis when its selected candle snapshot is
stale, proxy, delayed or unexpectedly gapped, or when the quote fails its
freshness and quality checks. Those are safeguards, not proof that a feed
labelled reference is truly real-time or suitable for a particular broker.
Weekend and market-closure periods can also make data stale; do not treat an
old quote as current merely because the service is running.

### Calendar and news

The latest documented calendar check, on 2026-12-02, found two unclassified
`ALL` currency rows; a subsequent direct request received HTTP 429. Its
**current** status was not tested for this report. The calendar is an
unofficial community mirror, and even a clean response cannot prove that
upstream coverage is complete.

When calendar or news context is unavailable, the Copilot may still generate a
clearly limited report and caps its evidence rating at low. This does **not**
clear event risk. The paper-risk gate separately blocks new or changed exposure
when calendar risk coverage is unavailable. Verify material scheduled events
independently against appropriate primary sources rather than interpreting
missing calendar data as no events. See [risk decisions](risk-decisions.md#gates).

### Charts and private research

The report chart is tied to the selected closed-candle snapshot; its capture
is local. The current flow analyzes structured evidence, **not an AI
interpretation of an external platform screenshot**. Automated capture from
external chart platforms was deferred pending specific access rights.

The private library requires local session authentication and explicit review.
It is currently disabled in the running API. Reviewed private lessons can be
searched alongside a report, but they are not sent to the model as hidden
context; uploaded files and reviews remain local. PDF and image extraction
requires local tools and sandbox support; OCR may be inaccurate. Files are not
encrypted by the app, and the parser's per-process resource limit is not an
aggregate process-tree quota. See [private knowledge operations](../apps/api/src/knowledge/README.md).

## 3. What works for manual research today

The software is designed to combine a quote and closed-candle snapshot with
technical calculations, recent news themes and available calendar events in a
single Copilot report. It displays provenance, limitations and a separate
evidence-strength rating. A chart capture and local review library support the
workflow, subject to their setup and limitations.

This makes the tool a **research assistant**, not an automated decision-maker.
An independent trader can decide whether to use its output alongside their own
checks and, separately, place an order with a broker. That is a personal decision
outside the application's current execution flow; nothing in this report
recommends placing a particular trade or guarantees a result.

The API was healthy during this assessment, but the web listener on port 3001
was not running at that moment. The [local setup](../README.md#getting-started)
describes starting the database and application. The configured web origin is
port 3001, so a web server started on another port must have matching origin
configuration. Do not copy or disclose credentials when checking setup.

## 4. Paper trading and operational gaps

- **Event-risk coverage:** the last documented calendar check failed integrity
  checks, which blocks new or changed paper exposure until a valid assessment is
  available. Do not weaken this gate merely to produce simulated trades.
- **Scheduler disabled:** background paper stop/target evaluation is disabled in
  the current running configuration. Do not assume paper positions will be
  evaluated automatically while it is disabled or while the API is down.
  Enabling it can cause periodic provider requests and should follow a quota
  and operational review. See [paper scheduler](../apps/api/src/paper-trading/scheduler.ts).
- **Persistence and recovery:** paper mutations require a MongoDB replica set
  and transaction support. The local database responded during this assessment,
  but backup, restore, downtime recovery and process-failure behavior were not
  revalidated here. See [paper lifecycle](paper-lifecycle.md).
- **Local security:** authentication is disabled in the running development
  configuration. The API is bound to loopback, but that is not protection
  against every local process or a shared-user environment. Keep it private;
  use the documented authenticated setup before enabling the private library or
  exposing services beyond the local machine.
- **External service boundaries:** hosted AI receives the non-private market
  evidence described in the [OpenAI setup](../README.md#configure-openai-for-copilot).
  Check provider terms, request quotas, spending limits and data-use policies.
  Credentials must stay on the server and out of version control.

## 5. Automated real-money trading: separate future scope

`LIVE_TRADING_ENABLED=true` is rejected by configuration validation; this is not
a switch that activates an existing broker adapter. See
[configuration validation](../packages/config/src/env.ts).

If automated execution is ever separately requested, it requires at least:

1. An explicitly authorized broker integration and verified account,
   instruments, contract specifications and permissions.
2. Deterministic server-side risk checks and order validation that do not rely
   on the language model for arithmetic or permission to trade.
3. Correct handling of order states, duplicate requests, partial fills,
   rejected orders, disconnections, reconciliation and restart recovery.
4. Explicit user controls, audit trails, alerts and an independently tested kill
   switch, with safe behavior when the app or provider is unavailable.
5. Evidence from realistic historical and prospective paper evaluation,
   operational/security review, and a separate explicit release decision.

These are necessary considerations, not a guarantee of safe or profitable
execution. The current paper-risk engine is not proof that a real broker
integration would be safe.

## 6. Prioritized route to evidence-based use

| Priority | Action | Evidence to collect | Result if unresolved |
| --- | --- | --- | --- |
| 1 | Restore and independently validate calendar coverage, including the `ALL` rows, source completeness and rate-limit behavior. | Fresh, correctly classified events and explicit limitations, checked against primary sources. | Research remains limited and paper exposure may be blocked. |
| 2 | Verify data and operations for the instruments and timeframes actually used. | Observed timestamps, gaps, bid/ask, provider status, licensing, quotas, model cost and independent venue comparison. | A report may be stale, delayed, unavailable or unsuitable for execution. |
| 3 | Define a specific testable trading process before measuring it. | Entry, exit, invalidation, holding period, instrument, costs and a record of changes; predefine evaluation criteria. | A narrative or a direction alone cannot be evaluated as a complete strategy. |
| 4 | Run historical tests on suitable data, then evaluate forward using paper trades. | Net outcomes, sample sizes, exclusions, drawdown and results across periods, with realistic costs and a genuinely held-out evaluation. | Profitability and robustness remain unknown. |
| 5 | Verify paper operations and recovery. | Calendar gate behavior, scheduler operation, database transaction support, monitoring and a tested backup/restore. | Simulated results and position lifecycle may be unreliable during outages. |
| 6 | Decide separately whether live automation is desired. | Written scope and authorization, broker-specific design and verification, independent risk and operational review. | Real order execution remains unavailable. |

Agree on acceptance criteria **before** reviewing results. A small or favorable
sample, an in-sample backtest, a low/medium evidence label, or a single successful
AI response is not enough to establish an edge. Even a well-designed evaluation
cannot guarantee future results.

## 7. Bottom line

There is a usable foundation for research, and the chosen data and AI providers
have worked in a past live sample. The main gap is not merely connecting keys:
the local app has not accumulated a measured paper or backtest record, calendar
risk coverage was previously impaired, and the full trading scenario has not
been prospectively validated. Real broker execution is intentionally absent.

The sensible next milestone is a reliable, properly sourced research and paper
workflow with an independently evaluated trading process. Whether to risk real
capital remains a separate personal decision; no software can promise profit.
