# Provider Evaluation

**Historical endpoint observations:** 2026-10-27
**Scoped review date:** 2026-12-02
**Budget:** $0
**Instruments:** XAU/USD, EUR/USD, GBP/USD

This document records what was actually verified from this development environment, what
is documented by providers, and what remains unverified. It is deliberately conservative:
a source is not "trading-grade" just because it responds to HTTP.

On 2026-12-02, a separate local credentialed check obtained OANDA practice quotes and
200 Twelve Data hourly candles for each of the three instruments, and one EUR/USD
analysis used `gpt-4o-mini` without fallback. These are point-in-time observations,
not proof of continuous access, data licensing, absence of delay, or profitability.
The calendar reported two unclassified `ALL` rows, so event-risk coverage remained
unavailable; a subsequent direct feed request returned HTTP 429.

On 2026-12-05, a bounded community-feed request returned two global `All`
rows for OPEC meetings. Forex Factory's calendar metadata labels the matching
events worldwide, all-day and time-masked. The application displays global
rows for all supported instruments, but treats their timing and relevance as
unverified and keeps paper event-risk coverage unavailable. The observed
metadata does not establish that the feed contains every relevant event.

On 2026-12-05 at approximately 15:22 UTC, one local batch request returned
OANDA practice quotes for all three instruments, observed at approximately
21:59 UTC on December 4 and explicitly marked stale (about 17 hours old).
One uncached Twelve Data hourly candle request per instrument returned 200
records, labelled reference and non-proxy by the application. These labels
do not independently verify freshness, completeness, delay or licensing.
No model request was made because the quote freshness gate did not pass. This
check used existing credentials; actual provider charges, remaining quota and
ongoing entitlements were not independently verified.

On 2026-12-05 at approximately 17:05 UTC, one local news request returned one
requested headline and six source statuses reported as `ok`, with no skipped
rows or feed error. This is a point-in-time application observation, not an
independent verification of each source's terms, completeness or accuracy.

A bounded alternative-source review found no single verified free replacement:
the [Federal Reserve calendar](https://www.federalreserve.gov/newsevents/calendar.htm)
covers Fed events; the [Eurostat calendar](https://ec.europa.eu/eurostat/news/release-calendar)
covers Eurostat releases and its data-specific reuse and machine interface were
not established; the [ONS calendar](https://www.ons.gov.uk/releasecalendar)
covers ONS releases and links to the
[Open Government Licence](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/)
for covered material. BLS calendar and developer pages returned 403. These
sources do not independently establish complete USD/EUR/GBP and global event
coverage. No adapter or paid subscription was added.

Another free-source review on 2026-12-05 found accessible calendars that are
useful as partial references, but not a complete replacement for the event-risk
gate:

- [ONS iCalendar](https://www.ons.gov.uk/calendar/releasecalendar) contains
  timed UK statistical releases, but does not cover all Bank of England events.
  [ONS terms](https://www.ons.gov.uk/help/terms-conditions) generally place
  content under the Open Government Licence, subject to exceptions. Its
  [automation guidance](https://developer.ons.gov.uk/bots/) documents rate
  limits, identifying user agents and `Retry-After`.
- [BEA iCalendar](https://www.bea.gov/news/schedule/ics/online-calendar-subscription.ics)
  contains timed US BEA releases, not all US events. BEA provides
  [citation guidance](https://www.bea.gov/help/guidelines-for-citing-bea);
  calendar-specific reuse and polling limits were not established.
- [Eurostat iCalendar](https://ec.europa.eu/eurostat/o/calendars/eventsIcal?theme=0&category=0)
  was accessible, but sampled events were date-only. It does not cover all
  ECB and national releases. [Reuse terms](https://ec.europa.eu/eurostat/help/copyright-notice)
  require attribution and have exceptions.

Federal Reserve, ECB and Bank of England pages can provide additional partial
cross-checks; their available formats, exact timing and automation terms were
not all established. BLS and OPEC pages returned 403 during the review. No
complete, freely accessible USD/EUR/GBP and global event set was verified, so
no source was promoted to complete coverage and paper risk remains fail-closed.

### Licensed calendar candidates

Public documentation reviewed on 2026-12-05 identifies candidates, not a
verified complete feed. No trial, account or subscription was purchased.
Prices and quotas can change and must be reconfirmed before any purchase.

| Candidate | Published information | Key open questions |
|---|---|---|
| [Finance Calendar](https://www.financecalendar.com/pricing/) | Starter advertises US$4.99/month for personal and internal use, 250 requests/day and 5,000/month, with filtering across 15 currencies. Its [Free Developer](https://www.financecalendar.com/api/terms/#free-developer-schedule-access) schedule-only tier requires an approved key, allows 10 successful responses/day and 100/month, and has a seven-day window, at most three country filters and 20 records per response with truncation reported. | Whether either tier covers all required global and central-bank events, timely updates and source-specific reuse. Free-tier truncation and quotas may prevent complete coverage; its different schema must be evaluated separately. The paid tier's 92-day query limit is not a guarantee of future coverage. |
| [Econoday](https://www.econoday.com/enterprise/global-economic-data/) | Advertises US and global releases, central-bank events, event times and coverage of 18+ countries and regions. | Pricing, quotas, license terms, forward horizon and completeness require confirmation. |
| [FXStreet](https://docs.fxstreet.com/api/calendar/) | Documents authenticated event and occurrence APIs and calendar update webhooks. | Pricing, quotas, permitted use, coverage and forward horizon require confirmation. |
| [Trading Economics](https://docs.tradingeconomics.com/economic_calendar/schema/) | Documents UTC event times, timing-precision flags and source/update fields. | Plan pricing, quotas, permitted use, forward horizon and completeness require confirmation. |

Before promoting any feed to the paper-risk gate, define the required event
universe and compare its event identities, UTC times, revisions and omissions
against official publisher schedules over multiple weeks. Confirm licensing,
quota and freshness commitments. Such sampling supports only the tested scope
and period; it cannot prove global completeness.

## 1. Requirements

A market-data provider must supply:

- XAU/USD, EUR/USD and GBP/USD coverage with unambiguous symbols.
- OHLCV candles with reliable timestamps and enough history for indicators.
- Bid/ask or a clearly labelled mid-only quote.
- Reasonable rate limits for a single-user app.
- Terms that permit personal research use (or a documented free tier).
- A failure mode that is visible and does not fabricate values.

## 2. Summary

| Provider | Data | Auth | Cost | Status | Quality tier |
| --- | --- | --- | --- | --- | --- |
| Swissquote public feed | Quotes for all three, bid/ask | None | Free | **Verified working** | Reference (undocumented public feed) |
| Yahoo Finance chart | OHLCV for EUR/USD, GBP/USD, `GC=F` gold futures | None | Free | **Verified working** | Reference; `GC=F` is a proxy for XAU/USD |
| Twelve Data | Direct XAU/USD and FX candles/quotes | API key | Free tier | Hourly candles observed for all three on 2026-12-02 | Reference; delay and licensing unverified |
| OANDA practice | Direct XAU/USD/FX pricing and candles | Token + account | Free practice | Practice quotes observed for all three on 2026-12-02 | Reference; not an execution connection |
| Forex Factory community JSON | Economic calendar (current week) | None | No cost observed in historical checks | Incomplete classification and subsequent 429 observed on 2026-12-02 | Reference; unofficial mirror; completeness unverified |
| FXStreet RSS | News | None | No cost observed in historical checks | Historically observed; **not re-verified here** | Reference; terms not reviewed |
| MarketWatch RSS | News | None | No cost observed in historical checks | Historically observed; **not re-verified here** | Reference; terms not reviewed |
| ECB / Fed / BoE / BBC RSS | Official/primary news | None | No cost observed in historical checks | Historically observed; **not re-verified here** | Primary/reference; terms not reviewed |
| Ollama | Local LLM narrative | None | Free (local compute) | Not installed here | Optional |
| Gemini API | LLM narrative | API key | Free tier | Adapter implemented; **not verified without key** | Optional |

## 3. Verified market-data endpoints

### 3.1 Swissquote public quotes

```
GET https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/XAU/USD
GET https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/EUR/USD
GET https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/GBP/USD
```

Observed on 2026-10-27:

- HTTP 200 for all three.
- JSON array with `topo.platform`, `topo.server`, `ts` (epoch ms) and
  `spreadProfilePrices[]` containing `spreadProfile`, `bidSpread`, `askSpread`, `bid`,
  `ask`.
- Multiple platforms/servers per instrument. The adapter selects the tightest spread
  and records the platform/server in provenance.
- XAU/USD returned a bid/ask around 4009.47/4010.14, with `ts` matching the retrieval
  time.

Caveats:

- This is a public website feed, not a documented partner API.
- No SLA, no guaranteed latency, no historical data.
- Terms of use must be reviewed before public deployment. Personal/local reference use
  only for now.
- It is labelled `reference` in the UI and cannot enable live trading.

### 3.2 Yahoo Finance chart

```
GET https://query1.finance.yahoo.com/v8/finance/chart/EURUSD=X?interval=1d&range=5d
GET https://query1.finance.yahoo.com/v8/finance/chart/GBPUSD=X?interval=1d&range=5d
GET https://query1.finance.yahoo.com/v8/finance/chart/GC=F?interval=1d&range=5d
```

Observed:

- HTTP 200 for all three; JSON `chart.result[0].timestamp[]` and
  `indicators.quote[0].open/high/low/close/volume`.
- `XAUUSD=X` returned HTTP 404; there is no verified spot XAU/USD symbol on this
  endpoint.
- `GC=F` returned COMEX gold futures data. It is **not** spot XAU/USD; the app labels
  it as a proxy and shows a warning.
- Meta includes exchange timezone and `regularMarketTime`.

Caveats:

- Unofficial public endpoint; terms and stability are not guaranteed.
- Daily data has weekend gaps (expected). Intraday history depth varies.
- Volume for FX is often zero/absent; do not treat it as reliable FX volume.

### 3.3 Twelve Data (upgrade path)

Documented free tier (verify current terms before relying on it):

- REST API with `time_series` and `quote` endpoints.
- Supports forex and metals symbols such as `XAU/USD`.
- Free tier historically limited to ~800 API credits/day and ~8 requests/minute.
- Requires an API key. A local check returned 200 hourly candles for each supported
  instrument on 2026-12-02; other intervals, ongoing freshness and licensing remain
  unverified.

Adapter behaviour without a key: `not_configured`; no fallback to fabricated data.

### 3.4 OANDA practice (upgrade path)

Documented practice environment:

- `https://api-fxpractice.oanda.com/v3/...`
- Candles: `/v3/instruments/XAU_USD/candles?granularity=D&count=...`
- Pricing: `/v3/accounts/{accountId}/pricing?instruments=XAU_USD,EUR_USD,GBP_USD`
- Requires a free practice account, personal access token and account id.
- Free demo account; no real funds required.
- A local practice account returned quotes for all three instruments on 2026-12-02.
  This does not verify live-account access or trade execution.

Adapter behaviour without credentials: `not_configured`.

### 3.5 Rejected / unavailable sources

| Source | Observed | Decision |
| --- | --- | --- |
| Stooq CSV | HTTP 200 but returned a JavaScript bot challenge, not CSV | Not used |
| FRED CSV | Request timed out from this environment | Not used; key-based API is a later option |
| Trading Economics guest | HTTP 410 Gone | Not used |
| TradingView economic calendar | HTTP 403 | Not used |
| Forex Factory HTML | HTTP 403 | Use the community JSON mirror with caveats |
| Goldprice.org JSON | HTTP 403 | Not used |
| LBMA JSON | HTTP 403 | Not used |
| Alpha Vantage demo | Demo key only; no usable free response for XAU | Deferred |
| FMP demo | HTTP 401 | Deferred |

## 4. News sources

RSS feeds previously observed on 2026-10-27 (not re-fetched for this task):

| Source | URL | Historical observation |
| --- | --- | --- |
| FXStreet | `https://www.fxstreet.com/rss/news` | HTTP 200, RSS 2.0 |
| MarketWatch top stories | `https://feeds.content.dowjones.io/public/rss/mw_topstories` | HTTP 200, RSS |
| ECB press | `https://www.ecb.europa.eu/rss/press.html` | HTTP 200, RSS |
| Federal Reserve press | `https://www.federalreserve.gov/feeds/press_all.xml` | HTTP 200, RSS |
| Bank of England news | `https://www.bankofengland.co.uk/rss/news` | HTTP 200, RSS |
| BBC Business | `https://feeds.bbci.co.uk/news/business/rss.xml` | HTTP 200, RSS |

This historical HTTP observation is not a current access check or a rights determination.
In particular, no RSS feed or provider terms page was fetched during this task.

Rules:

- Store headline, short summary, canonical link, publisher, published time and fetched
  time. Do not store full article bodies.
- Deduplicate by canonical URL and normalised title.
- A sentiment/relevance score is not a price prediction.
- Review each publisher's terms before public deployment.

### 4.1 Bank of England RSS and CFTC Commitments of Traders

Neither source was added to configuration or code during this evaluation.

- **Bank of England RSS:** the existing feed URL was recorded as responding in the
  2026-10-27 historical check, but access was not re-tested and official RSS reuse,
  redistribution, attribution and caching terms were not verified. Do not treat that
  old observation as current permission or availability.
- **CFTC Commitments of Traders (COT):** this is a possible source of aggregate
  positioning context, not individual bank or trader positions. COT reports are
  published weekly with a delay, so they must not be presented as current or
  institution-specific positioning. The official access method, current data
  availability, reuse/redistribution rights, update schedule, revisions and quota
  expectations were not verified in this task.

The earlier scoped source review did not request current provider feeds, credentialed
endpoints or private data; the separate local check above did request configured feeds
and credentialed endpoints.
Before either source can be evaluated for implementation, verify its official terms
and data-access documentation, then record the exact permitted use, source URL,
publication time versus observation/report date, polling limit and age label. Until
then, neither is an approved source and no inferred consensus or private positions
may be shown.

### 4.2 Polling, caching and age

- News normal reads use the configured in-process TTL (`NEWS_POLL_MINUTES`, default
  15 minutes; configuration permits 1–1440 minutes). Concurrent refresh calls share
  one request per configured feed. A news response older than 15 minutes is marked
  stale/unavailable to consumers even if a longer cache TTL was configured. A stale
  read does not trigger an extra provider request; a deliberate `force` refresh does
  bypass the normal cache TTL. RSS 429 responses are not retried immediately;
  `Retry-After` is honored with a minimum 60-second cooldown and error cache.
- Calendar normal reads use the configured in-process TTL (`CALENDAR_POLL_MINUTES`,
  default 60 minutes; configuration permits 1–1440 minutes). Calendar responses older
  than 60 minutes are marked stale and event-risk coverage fails closed, even if a
  longer cache TTL was configured. A stale read does not trigger extra polling.
  Concurrent calendar refreshes coalesce, and a 429 honors `Retry-After` with a
  minimum cooldown. Deliberate forced refreshes can bypass the normal cache TTL, but
  not an active rate-limit cooldown.
- These are local cache/freshness policies, **not provider-granted quotas or freshness
  guarantees**. RSS publisher and community-calendar terms, access limits and
  redistribution rights remain unverified. Before deployment, confirm allowed
  polling, caching, display and redistribution for each configured source. Outside an
  active 429 cooldown, deliberate forced refresh calls can bypass the configured TTL;
  no provider-terms-based rate limit is enforced on sequential manual force calls, so
  keep them bounded operationally until terms and limits are confirmed.
- Cached responses preserve their original `fetchedAt` and `cached` flag. Source
  `ok` status describes the last fetch, not the age of a cached result. Consumers
  must check the feed-level `error` and timestamp, not infer current coverage from a
  prior successful source status.

## 5. Economic calendar

Historical endpoint observation (2026-10-27):

```
GET https://nfs.faireconomy.media/ff_calendar_thisweek.json
```

Observed: HTTP 200, JSON array with `title`, `country`, `date` (ISO with offset),
`impact`, `forecast`, `previous`. No `actual` field. The "next week" URL returned 404
during evaluation.

Caveats:

- Unofficial community mirror of Forex Factory data.
- Current week only.
- Times include an offset; normalise to UTC and display in the user's timezone.
- Impact labels are source metadata, not a guarantee of market reaction.
- Verify high-impact events against the primary statistical agency before trading.
- The provider may return HTTP 429, including from a deployed host even when it
  works from another network. After a rate limit, the API waits at least one
  minute and honors a longer `Retry-After`, including for manual refreshes.
  Cooldowns and request coalescing are in-process and reset on API restart; they
  do not guarantee access if the provider continues to deny requests. The feed
  stays unavailable, and paper-risk checks fail closed, until a fresh fetch succeeds.
- A successful parse only confirms the rows received could be classified; it does not
  prove the upstream community feed contains every relevant event. The 2026-12-02
  fetch contained two rows with currency `ALL`; their event-risk relevance remains
  unclassified, and the next direct request received HTTP 429. Existing event-risk checks reject
  detected malformed/unknown rows, empty feeds and stale feeds, but a syntactically
  valid partial upstream response remains indistinguishable from a complete response.

## 6. AI providers

| Provider | Auth | Cost | Notes |
| --- | --- | --- | --- |
| Ollama | None (local) | Free compute | Requires local installation and a model; not installed in this environment. |
| Gemini API | API key | Free tier (limits apply) | Hosted; requires account and key. |
| OpenAI-compatible | Base URL + key | Varies | Supports OpenRouter/Groq/local LM Studio-style endpoints. |

AI is optional. The deterministic analysis pipeline runs without a model. AI output is
schema-validated and never has order authority.

## 7. Recommendation

1. Keep the existing reference sources limited to local evaluation until current access
   and reuse terms are reviewed; historical HTTP success alone does not clear a source
   for deployment.
2. **Label every limitation** (gold proxy, delayed/reference tier, current-week calendar,
   unofficial feeds).
3. **Add Twelve Data or OANDA practice** as the first paid/account upgrade for direct
   XAU/USD history and intraday candles.
4. **Do not describe any of these sources as trading-grade** until a provider with
   documented SLA, licensing and verified instrument coverage is in place.
5. **Re-check terms, limits, completeness and endpoints** before public deployment or
   any live use. BoE RSS and CFTC COT remain unevaluated and are not configured.

## 8. Verification log

| Date | Check | Result |
| --- | --- | --- |
| 2026-10-27 | Swissquote XAU/USD, EUR/USD, GBP/USD quotes | 200, bid/ask + timestamps |
| 2026-10-27 | Yahoo `EURUSD=X`, `GBPUSD=X`, `GC=F` | 200, OHLCV |
| 2026-10-27 | Yahoo `XAUUSD=X` | 404 |
| 2026-10-27 | Forex Factory weekly JSON | 200, fields present, no actual |
| 2026-10-27 | RSS feeds (six) | 200, valid XML |
| 2026-10-27 | Stooq CSV | Bot challenge, not usable |
| 2026-10-27 | Trading Economics guest | 410 |
| 2026-10-27 | TradingView calendar | 403 |
| 2026-10-27 | Twelve Data / OANDA | Not tested (no credentials) |
| 2026-10-27 | Ollama | Not installed |
| 2026-12-02 | BoE RSS / CFTC COT access and terms | Not re-verified; no feeds or credentials used; not added |
| 2026-12-02 | OANDA practice quotes and Twelve Data hourly candles | Responses received for all three supported instruments; terms and delay not verified |
| 2026-12-02 | OpenAI-compatible Copilot | One EUR/USD analysis used the configured model without fallback |
| 2026-12-02 | Forex Factory community calendar | Two `ALL` rows unclassified; next direct request returned 429; event-risk coverage unavailable |
