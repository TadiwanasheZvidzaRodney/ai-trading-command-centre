# Shared accounting model

New paper fills and backtest runs use `ACCOUNTING_VERSION=2`, implemented in
`packages/shared/src/accounting.ts`. The database-backed API and reusable paper
engine use the same conversion, fill, P&L and performance functions as backtests.

## Units and execution

- Accounts and P&L are USD. Quantity calculations use **base units**, not lots.
  Convert using the instrument's `contractSize`: one FX lot is 100,000 base
  units; one gold lot is 100 ounces.
- A long enters at ask plus adverse slippage and exits at bid minus adverse
  slippage. A short does the reverse. Prices round to instrument precision.
- Spread and slippage are already embedded in execution prices. They must not
  also be subtracted as cash charges. The `slippage` field is modeled USD
  attribution, not a second debit.
- `commissionPerLot` is **USD per lot per side**. Each side's commission rounds
  to cents when booked. `FillCosts.total` and closed-trade `costs` contain cash
  commissions only.
- Cash and reported P&L round to cents using decimal, half-up arithmetic. A
  closed trade's gross P&L rounds before cash commissions are deducted.

## Reconciliation

```text
gross P&L = (exit fill - entry fill) × base units × direction
closed net P&L = gross P&L - entry commission - exit commission
cash balance = starting balance + sum(closed net P&L) - open-position entry fees
equity = cash balance + sum(open gross unrealized P&L)
total P&L = equity - starting balance
```

Entry commission reduces cash immediately. Closing adds gross P&L less the exit
commission: it does not charge entry commission a second time. Open P&L marks
longs at bid and shorts at ask, without precharging future exit fees/slippage.
An unavailable mark can still be stale; data-quality enforcement is separate
work and is not solved by these accounting identities.

The account API's `currentBalance` and analytics' `accountBalance` mean **cash**;
`equity` is separate. Position sizing callers use equity. `realizedPnL` is the
sum of closed net trade results; `openEntryCosts` explains paid entry commissions
that are not yet part of a closed trade. Daily P&L means UTC **cash** P&L: entry
fees on entry day and gross realized P&L less exit fees on exit day, not open
mark-to-market movement.

Initial risk is frozen at fill:

```text
initial risk = abs(entry fill - initial stop) × base units
R = closed net P&L / initial risk
net return % = closed net P&L / entry notional × 100
```

Moving a stop does not change initial risk. R is `null` when initial risk is
zero; it is not fabricated as zero. Initial risk is price-distance risk and
excludes fees; cost-aware order approval remains part of the risk work.

## Performance

Win/loss/breakeven counts classify rounded **net** P&L. Profit factor is the sum
of positive net results divided by the absolute sum of negative net results:
it is `0` for all-loss results and `null` when there are no losses. No-trade
expectancy is `0`. Valid R values that sum to zero produce `totalR=0`, not `null`.

Drawdown uses the running high-water mark, computing maximum dollar and maximum
percentage decline independently. Paper journal drawdown is a **closed-trade**
curve, not a historical intraday-equity record. Backtest drawdown uses its
sampled marked-equity curve, including entry fees and spread on open positions.
Their bases differ and must not be presented as identical observations.

## Backtests and legacy data

Backtests assume OHLC represents a midpoint and synthesize bid/ask with the
configured spread. This is a simulation convention, not proof that a reference
or futures-proxy feed is executable. Both ordinary and end-of-data exits use
the same settlement function. The accounting version is part of the input hash
so corrected runs cannot collide with old run identifiers.

Backtest engine version 3 checks long exits against modeled bid and short exits
against modeled ask, including gap and stop-first assumptions. The prior engine
checked triggers against midpoint candles; its stored results remain readable,
but their verdict is downgraded to insufficient evidence. Candle OHLC cannot
establish intrabar order or actual liquidity, spread changes or executable fills.

New runs retain selected candles, a dataset digest, source assessment and
explicit cost and instrument assumptions. This is not yet a reproducible
implementation: the built-in strategy and its dependencies lack a verified
implementation digest. Replay therefore remains unavailable, even when candles
were retained; a version label or input hash does not establish code identity.
Legacy runs without retained inputs also cannot be replayed. A retrospective
split is not a prospectively frozen holdout and cannot prove an edge.

Pinned runs are capped at 5,000 candles and 12 MiB per run, with an aggregate
limit of 1,000 runs and 512 MiB. Capacity and run insertion use MongoDB
transactions; store and restore the `backtest_capacity` collection together
with `backtest_runs`. If commit outcome is unknown, check the reported run ID
before retrying. Failed reservations from earlier development versions are
not automatically reconciled; do not edit the counter without an audited
recovery procedure.

Split metrics attribute a closed trade's complete net P&L, including both
commissions, to the period in which it exits. Their starting and ending equity
therefore describe a closed-trade curve, not marked equity or exact cash at a
boundary while a position is open. An out-of-sample verdict counts only trades
whose signal was generated within the out-of-sample period; earlier signals
remain in the exit-period metrics but are excluded from the verdict. The engine
version is included in the input hash. Stored runs made before this correction
are not rewritten: the API marks their verdict as insufficient evidence and
asks for a rerun before relying on split metrics.

Existing stored closed trades and backtests are **not rewritten**. Old records
do not always identify historical exit commission/slippage separately, so an
automatic "correction" could invent cash flows. Analytics expose `legacyTrades`,
the journal warns when they are included, and old backtests carry a rerun
warning in the UI. New closures of legacy positions remain tagged legacy.
Audited migration/reconciliation of those records is still required before
claiming historical data is fully reconciled.

Golden tests cover both directions on all three instruments across the API
service, reusable paper engine and backtester, plus fees, UTC date boundaries,
frozen R, minimum-size rounding and empty/winning/losing/breakeven metrics.
These tests do not establish atomic persistence or trustworthy market data.
