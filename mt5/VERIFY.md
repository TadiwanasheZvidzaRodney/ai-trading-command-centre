# Observer desktop acceptance

Use a demo account with the same login and exact broker server as the phone. Sign in locally. Keep credentials, account numbers and raw exports outside Git. Open positions and history come from the broker. Desktop chart templates, local files and EAs stay on the desktop.

## Terminal

1. Open File → Open Data Folder in MT5. Copy Experts/ATC_Observer.mq5 and Include/ATC/Observer into the corresponding MQL5 folders. Compile in MetaEditor. Require zero warnings and errors. Record the terminal build and the source commit.
2. Attach the Observer to the exact broker gold symbol. Set ExpectedDemoLogin, ExpectedServer and GoldSymbol locally. Turn on WriteLocalSnapshot. Keep upload, journal and history off for the first check. Automated order execution is unnecessary.
3. During active quotes run the following from the repository with a fresh private output path. Replace SNAPSHOT with the full path to the chart's ATC-Observer-*.json in MQL5/Files. Export the same symbol and interval from the terminal's tick history as a UTF-8 tab-separated file with millisecond broker times and both bid and ask. Keep broker time unchanged.

```sh
python3 mt5/Tests/verify_session.py ~/demo-samples.jsonl --snapshot SNAPSHOT
python3 mt5/Tests/verify_session.py ~/demo-samples.jsonl --ticks TICKS.tsv
```

4. Require 20/20 matches. Verify the broker's UTC offset and its effective dates independently. Pair in MT5 connections, allow the exact HTTPS API origin in terminal WebRequest settings and put the origin and device token on separate lines in MQL5/Files/ATC-Observer.cfg. Keep the file private. Enable upload, then history within verified OffsetValidFrom and OffsetValidUntil bounds. EnableJournal opts into the entire demo statement.
5. Use Settings → System health to check heartbeat, quote age, M5 close, scanner and reconciliation. Compare the last closed bars and setup annotations with the broker chart. Confirm the same demo positions on the phone. Check an existing partial close and a reversal against the broker statement. Leave missing cases pending.

## Notification and recovery checks

Configure the API with MT5_OBSERVER_ENABLED, session authentication, ENABLE_SCHEDULER and a persistent MongoDB replica set. Generate VAPID keys once using the installed web-push CLI in a private administrator terminal. Supply ATC_VAPID_PUBLIC_KEY, ATC_VAPID_PRIVATE_KEY and ATC_VAPID_SUBJECT (a monitored mailto address) to the API via its secret store. Keep the private key server-side. Run a persistent API process for background delivery.

Enable push in Settings on the production HTTPS origin. Send a test, then close the browser and use a second signed-in browser to check a scheduled event. Record visible arrival on Android, age, routing, expiry and quiet hours. Check read state after refresh. Acceptance by a push service alone cannot establish receipt.

Observe one full trading session. On an isolated demo device, check removal of the EA, network interruption and restart. Confirm recovery without duplicate trades, verify account mismatch rejection and test revocation on a disposable pairing. Keep an anonymised run log with timestamps, check outcomes and unresolved issues. Do not mark the live checks complete from synthetic tests.
