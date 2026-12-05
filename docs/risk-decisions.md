# Authoritative paper-risk decisions

Every paper action that creates or changes contingent/open exposure is approved
from persisted server state and the shared risk gate in
`apps/api/src/paper-trading/risk-gate.ts`.

## Exposure-changing actions

- **Market order creation:** uses a fresh validated server quote for the planned
  fill, marks current positions, loads persisted cash/equity/daily P&L/orders,
  kill switch and calendar status, then evaluates the risk gate before writing.
- **Limit order creation:** validates at the requested limit and reserves its
  pending risk and position slot. A limit price is an order instruction, not a
  claimed market fill.
- **Limit fill:** requires a server quote that has reached the limit. It reloads
  account state, marks current positions, refreshes the kill switch/calendar,
  excludes only that pending order from existing exposure, and re-runs risk at
  the actual server-derived fill price. Limit fills cannot execute worse than
  their limit and do not receive adverse slippage beyond it.
- **Pending order modification:** stop, target, or quantity changes are
  revalidated against live spread and current persisted state. The old order is
  excluded and the updated proposal is checked as new exposure. Quantities must
  be exact supported lot increments.
- **Position closure/stop evaluation:** prices are server-derived; these actions
  reduce exposure and do not accept a client price. Client-supplied quotes or
  closes are rejected by strict request schemas.
- **Plan preview:** client-provided balances, losses, positions and orders are no
  longer accepted. Preview risk uses the server's quote, account and exposures.

## Gates

The server blocks a new/changed exposure for stale/unavailable valuation,
unavailable or delayed/proxy quotes, event-calendar unavailability, active kill
switch, invalid stop/target geometry, unsupported lot sizes, excessive spread,
event blackout, same-direction correlation, leverage, per-trade risk, projected
daily loss, total open **plus pending** risk, position count, or minimum R:R.
Missing event data is not treated as an event-free calendar. Per-trade and
reserved open risk include estimated entry and exit commissions; immediate
market entry commission is also projected against today's daily-loss limit.
Price risk and commissions remain distinct in persisted accounting.

The paper event gate reports “no known upcoming high-impact event” only when
calendar risk checks pass: the current Sunday-start UTC week has a non-empty
feed without skipped/unclassified rows, matching week boundaries, and the
24-hour assessment horizon ends before the exclusive week end. An empty feed,
malformed or unclassified rows, stale-week boundaries, a feed error, or a
horizon crossing or reaching the week end makes event risk unavailable and
blocks new/changed exposure. Only the explicitly recognized unsupported calendar
currencies AUD, CAD, CHF, CNY, JPY and NZD are filtered without counting as
parser skips; they have no direct mapping under this application's supported
instrument policy. Missing, malformed and unrecognized currency values count as
skips. Explicit global `All` events are shown for all supported instruments,
but also count as unverified coverage because their time and relevance are not
established. The calendar page surfaces provider/integrity errors.

These checks do not prove the feed complete or an interval event-free: the
upstream source provides no independent coverage/completeness marker, so a
valid-looking silently truncated response cannot be detected. The source remains
an unofficial reference and high-impact events require independent verification.

The position-size preview rounds down to the instrument lot step. Order
auto-sizing reserves round-trip commissions before selecting a quantity; an
explicit invalid quantity is rejected rather than rounded into a larger trade.

## Research evidence strength

The version 1 Copilot label is a descriptive checklist, **not** an estimated
chance of success, a calibrated forecast, or evidence of profitability. Its
direction is bullish only when structure is up, SMA-20 is above SMA-50, and the
latest closed candle is above SMA-20. The inverse gives bearish; missing or
disagreeing inputs give neutral. Indicators are derived from the same candles,
not independent votes.

The label is **low** for neutral direction, a failed/incomplete news or calendar
feed, fewer closed candles than requested, or the same quote and candle provider
identifier. Otherwise it is **medium**. **High is unavailable** until independent
directional corroboration can actually be verified. Different identifiers do not
establish independent underlying data; the presence of an event or theme does not
establish directional agreement.
Market-data safety gates apply before this checklist and still reject stale,
delayed, proxy or unexpectedly gapped inputs.

The model is instructed not to invent success probabilities, but its free-form
output is not guaranteed to follow instructions. Ignore any uncalibrated
probability it supplies. A high label does not mean a trade is likely to win.

## Historical direction replay

The Copilot evaluation endpoint replays the stored evidence direction, not the
model's prose or a complete trading strategy. Existing reports do not retain
structured entries, targets, invalidation levels, or forecast horizons. The
replay simulates one standard lot from the next eligible bar's open to its
close, with user-supplied full spread, slippage per fill and commission per
side. These assumptions are not actual fills.

Records are ordered chronologically into 60% development, 20% validation and
20% out-of-sample groups. These retrospective splits do not establish that the
strategy was pre-registered or prospectively validated, and no model is trained
in a walk-forward procedure. Duplicate snapshots and records or outcomes lacking
adequate timing, provenance, closed candles, direct data or gap-free coverage
are excluded and counted. Fewer than 30 evaluated out-of-sample signals or
inadequate coverage is insufficient evidence; even an adequately populated
result is descriptive only. No forecast calibration or probability is
measured, and historical replay cannot demonstrate future profitability.

## Known boundary

Risk checks now run on every supported create/fill/modify operation. Transaction
serialization and lifecycle recovery are being implemented separately; never
enable live brokerage based on the paper risk gate. This code remains paper-only.
