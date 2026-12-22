# ATC Observer 0.1.0

This release runs locally in desktop MT5. It has no trading, remote control or HTTP code. The web dashboard will not update yet. One chart instance samples the latest broker quote every three seconds. Samples cannot reconstruct tick history.

## Install on a demo terminal

1. Open the MT5 data folder. Copy `mt5/Experts/ATC_Observer.mq5` into `MQL5/Experts`. Open it in MetaEditor and compile with F7. Record the build number and any errors or warnings.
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

The future authenticated ingestion route uses mt5SnapshotSchema, which also requires streamId, generation and sequence. Do not invent these locally. The server must separately validate device ownership, symbol mapping, replay protection and clock freshness before using the observation.
