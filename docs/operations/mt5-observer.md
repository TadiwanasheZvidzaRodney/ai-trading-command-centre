# ATC Observer 0.5.0

This demo EA runs locally by default. Optional HTTPS uploads send observations only. There are no trading or remote control functions. The account-wide demo journal requires separate opt-in below. One chart instance samples the latest broker quote every three seconds. Samples cannot reconstruct tick history.

## Install on a demo terminal

1. Open the MT5 data folder. Copy `mt5/Experts/ATC_Observer.mq5` into `MQL5/Experts`. Copy the entire `mt5/Include/ATC` directory to `MQL5/Include/ATC`. Open the EA in MetaEditor and compile with F7. Record the build number and any errors or warnings.
2. Leave automated trading and DLL access disabled. Log in to a demo account. Open a dedicated gold chart, since the EA writes to the chart comment.
3. Attach ATC_Observer. Set ExpectedDemoLogin and ExpectedServer locally to the exact demo account number and broker server. Avoid sharing input presets. These identifiers stay out of the JSON. No password is needed.
4. Set GoldSymbol to the exact chart symbol including suffixes. The EA requires XAU base currency and USD profit currency. Missing broker metadata stops initialization. The allowed characters are ASCII letters, digits, dot, underscore, dash and #.
5. Leave BrokerUtcOffsetMinutes at 999 unless the current broker offset is verified. For UTC+2 set 120. Review after a daylight-saving change. Tick time comes from the broker and observation UTC depends on the host clock. Unknown offsets produce null and cannot establish quote age.
6. For a local JSON export, enable WriteLocalSnapshot. Find the chart-specific filename on the panel under MQL5/Files. Only the latest successful sample is retained. On stop, account change or write failure an old file may remain. Always check observedAtUtc. Remove the EA and delete the local file when done.

## Verify from the repository root

After npm ci, run these commands with Node 22 or later.

```sh
npm test -- packages/shared/src/mt5.test.ts
node --import tsx scripts/verify-mt5-observation.ts mt5/Fixtures/observation.json
```

The synthetic fixture has a spread of 25 points. Replace the final argument with the path to an actual terminal export. The command checks the contract only. A passing result cannot establish freshness, account ownership or broker authenticity.

## Terminal release checklist

- [ ] Compile in MetaEditor and attach with automated trading off.
- [ ] Compare bid, ask, raw broker timestamp and point spread against timestamp-matched demo ticks. Verify both two- and three-decimal formats where available.
- [ ] Validate the actual export with the command above. Confirm that the observed time advances, the broker clock is preserved and there are no login or server identifiers.
- [ ] Disconnect the network. If binding remains available the observation should report disconnected without a tick. If binding is lost, collection must stop. Reconnect and check recovery.
- [ ] Check a quiet market with a verified offset. Age over 15 seconds should say STALE. Unknown offset should say time unverified.
- [ ] Try an incorrect demo login, server or chart symbol. Initialization must fail. Change between two demo accounts and confirm the original binding cannot collect from the other account.
- [ ] Remove the EA. The panel clears and the file stops changing.

## Protocol boundary

Local files use mt5ObservationSchema in packages/shared/src/mt5.ts. The optional tick is absent for heartbeats. brokerTimeRaw is an ISO local timestamp with millisecond precision and no timezone suffix. Spread points equal (ask minus bid) divided by point. The observation time is UTC.

The authenticated ingestion route uses mt5SnapshotSchema, which also requires streamId, generation and sequence. Do not invent these locally. The server must separately validate device ownership, symbol mapping, replay protection and clock freshness before using the observation.

## Optional HTTPS transport

1. Deploy the matching [ingestion routes](mt5-ingestion.md) to staging and pair the gold symbol. Verify the canonical origin has a valid TLS certificate, requires no redirect and preserves the Authorization and X-ATC-Receipt headers. Never use a login page or URL shortener. Do not enable uploads on an unverified proxy.
2. Under the terminal's MQL5/Files directory create ATC-Observer.cfg as UTF-8 without a BOM, with Windows CRLF line endings. Line 1 is the exact lowercase HTTPS origin, for example https://api.example.com, without a path, port or trailing slash. Line 2 is the complete pairing credential including the device UUID and dot, without the Bearer prefix. This is a plaintext secret. Restrict the file to your OS account, exclude it from backups and do not share it. Use one instance per terminal.
3. In MT5 Options → Expert Advisors allow WebRequest for that exact HTTPS origin. Leave trading and DLL permissions disabled. EnableUpload defaults to false. Turn it on only for a paired demo terminal. File export remains independent. The Strategy Tester cannot run uploads.
4. Look for Stream ready, followed by Acknowledged #1. Check the corresponding owner status endpoint. Compare the raw symbol, timestamp, prices and spread. A receipt proves server acceptance only. A null offset still makes time unverified.
5. To stop, set EnableUpload to false. Revoke the device and remove the local configuration and allowlist entry when retiring the terminal.

### Delivery behaviour

Each three-second timer callback makes at most one blocking POST with a 1.5 second timeout. A boot nonce identifies stream retries. A new instance waits 61 seconds if another stream is active. Changed ticks and connectivity changes trigger snapshots. Unchanged observations act as heartbeats after roughly 15 seconds. Scheduling depends on terminal load. Tick time stays unchanged.

With X-ATC-Receipt set to v1, successful replies are ASCII text, either ATC1 STREAM followed by UUID and generation or ATC1 ACK followed by UUID, generation and sequence. Fields use single spaces. JSON remains the default. A bad receipt pauses delivery until reinitialization.

Timeouts, 408, 429 and server errors use exponential backoff from 3 to 60 seconds plus up to 500 ms jitter. Numeric Retry-After seconds can extend this interval. A nonnumeric Retry-After falls back to 60 seconds. Retry bytes are identical for up to 20 seconds. A connectivity change or expired frame supersedes the pending sample with a new sequence. No backlog is replayed. On authentication failure, validation error, snapshot conflict or a returned redirect, investigate and reinitialize. There is no application-level redirect handler. Check the terminal's own redirect behaviour before staging use.

### Verification

Run the following from the repository root. The C++ adapter exercises the same delivery state machine without a broker, network or credentials. It cannot verify MetaEditor syntax, terminal file handling or HTTP behaviour.

```sh
g++ -std=c++17 -Wall -Werror mt5/Tests/delivery.cpp -o /tmp/atc-delivery && /tmp/atc-delivery
npm test -- apps/api/src/mt5 packages/shared/src/mt5.test.ts
```

Before release, compile in MetaEditor. Verify local-only startup without a file, invalid configuration rejection, successful staging receipts and heartbeat timestamps. Interrupt connectivity for two minutes and check recovery with no queued history. Restart, rotate the credential, verify the old credential stops working and confirm secrets never appear in logs.

## 0.3.0 · Broker specifications and demo budget

Deploy the API and shared schema before updating MT5. The previous strict validator rejects the additional broker field. Version 0.2.0 terminals still work with the new API but do not supply the data needed to estimate size. No new environment variable, account login upload, trading permission or database migration is required.

When a demo quote is available, the Observer reads the contract, tick size, profitable and losing tick values, allowed volume range and step, stop and freeze levels, and base, profit, margin and account currencies. A changed specification changes the delivery key, even for an unchanged tick. Missing properties suppress the broker block. The latest accepted message replaces the previous specification, including clearing it when absent. The quote may remain visible as historical context. Unsupported currency codes, inconsistent grids or invalid values require investigation before sizing.

In MT5 connections, expand **Broker specs & demo risk**. The inputs stay in local component state. The risk calculator uses manual inputs even if the demo journal is enabled. Use the account currency for equity and round-trip commission per lot, quote price units for entry-to-stop distance and whole ticks for total additional adverse slippage. Commission and slippage start at zero and must be set for cost estimates. The distance already includes spread. For a buy, measure from entry ask to exit bid. For a sell, measure from entry bid to exit ask. The remaining distance after spread must be positive and meet the reported stop level in points.

The preview multiplies the number of adverse ticks including slippage by the loss tick value per lot, then adds commission per lot. It floors the budget divided by this loss to the volume step, caps at the maximum, and rechecks the estimated loss. A minimum lot above budget is rejected. Freeze level is displayed for reference. There is no margin, liquidity, aggregate exposure, swap, order permission or gap simulation. The preview cannot authorise trades or alter paper sizing. A current quote does not independently verify the broker's conversion rate.

### Terminal verification

- Compile in MetaEditor, then compare each reported field with the demo symbol specification and account currency. Confirm that point and tick size are distinct where applicable. Check the loss tick value against a demo OrderCalcProfit result for a valid volume and known stop distance in both directions.
- With synthetic USD inputs of 20 equity, 1% risk, 2.00 price distance, 0.01 tick size, 1 USD loss per tick per lot, 0.01 minimum and zero costs, expect a 0.20 USD budget and a 2 USD minimum loss. No size should be returned.
- Confirm a valid broker change updates the card. Stop uploads, disconnect or supply an unverified broker offset. Verify no size remains available. Check a legacy Observer and a rotated credential.
- To roll back, disable uploads or restore the 0.2.0 EA before reverting the API. Keep the device credential local.

[MT5 symbol property reference](https://www.mql5.com/en/docs/constants/environment_state/marketinfoconstants) · [Stop level and spread conventions](https://www.mql5.com/en/book/automation/symbols/symbols_spreads_levels)

## Demo journal · 0.5.0

**Sharing is off by default.** EnableJournal shares the entire bound demo account, including other symbols, all available deals, deposits, withdrawals, positions, currency, balance, equity and margin. The EA sends a SHA-256 pseudonym derived from server and login. Treat that value and statement data as private. Login, server, comments, customer names and credentials are excluded from the journal body. Local quote exports never contain the journal.

1. Deploy the API with session auth, MT5_OBSERVER_ENABLED, a writable MongoDB replica set and the mt5_statement index. Install the Experts file and the complete include directory (Delivery, History and Journal). Compile and verify ordinary uploads on one dedicated demo device first.
2. Set EnableUpload and EnableJournal true only after reviewing the scope. Candle uploads are independent. Use a new pairing to switch accounts. Do not run two observers against the same account at once.
3. Open Journal → MT5 demo and choose the device. Use Refresh journal to load the latest stored snapshot. Check its UTC timestamp even when quotes are connected. Deal times are broker wall times. Page through deals in groups of 50. Changes during pagination can shift page boundaries.
4. Compare the terminal history count and individual tickets with a statement from the same period. Net change sums signed profit, commission, swap and fee across every stored deal, including balance operations. Net cash flow sums DEAL_TYPE_BALANCE profit. Neither value represents trading performance. Credit operations, missing opening history and broker adjustments can cause discrepancies. Open positions come directly from the snapshot and floating profit is excluded from deal totals.
5. Turn EnableJournal off to stop journal uploads. Revoking a device stops all future writes. Stored data remains available to the owner. Paper balances and analytics remain independent.

### Recovery and acceptance checks

The device posts to /api/v1/mt5/journal. The owner reads /api/v1/mt5/devices/{id}/journal?page=0. A transaction fences the stream, credential and sequence, replaces the device snapshot and upserts deals by owner, account and ticket. Only the latest snapshot is retained. The EA reselects terminal history, sends up to 24 deals with a four-deal overlap and advances on an exact receipt. Transient failures retry the same bytes. A restart or observed disconnect triggers a full rescan. Restart manually after older corrections or a missed short disconnect. Missing historical rows are never inferred or deleted. Large histories may take time to scan. More than 64 positions, unsupported symbols or unreadable properties stop progress until resolved. Check the EA panel and restart after fixing a permanent rejection.

Before rollout, record the MetaEditor build and compile diagnostics. On isolated demo accounts compare a deposit, partial close, signed fees, swap, netting reversal and two hedged positions with broker exports. Disconnect during upload, reconnect, restart and verify unique ticket counts, amounts, open position IDs and an unchanged paper balance. Verify that disabling sharing stops journal requests and switching to an unbound account blocks collection.
