# Closed gold candles · Observer 0.4.0

This opt-in extension to [Observer setup](mt5-observer.md) sends broker candles for M1, M5, M15 and H1. It leaves the reference chart providers, paper account and execution paths unchanged. Stored candles do not reconstruct ticks.

## Staging setup

1. Deploy the API with MT5_OBSERVER_ENABLED, session auth and the existing MongoDB replica set. Confirm the unique indexes on mt5_candles and mt5_candle_revisions. Transactions require a writable primary. Pair a dedicated demo device for this specific broker, account and symbol. Pair a new device if switching feeds.
2. Copy the Experts file and all three include files under MQL5/Include/ATC/Observer, then compile in MetaEditor. Confirm ordinary snapshot receipts first. History requires EnableUpload and stays off unless EnableHistory is true.
3. Verify the broker clock against a dated UTC export. Set BrokerUtcOffsetMinutes and set OffsetValidFrom and OffsetValidUntil in broker wall time to bound a single period of constant offset containing the current time. Never use the phone timezone as evidence. Check the workstation UTC clock. Do not straddle a daylight-saving change. At expiry, history pauses. Verify the new interval, change the inputs and restart. Historical periods outside the active interval require separate reconciliation.
4. InitialClosedBars defaults to 1,000 per frame and accepts 1–100,000. The initial import is limited by loaded terminal history and the verified interval. Load the required chart history before starting. A new device starts a fresh dataset. Changing the initial count does not rewind an established checkpoint.
5. Enable history. Check the Observer panel, then MT5 connections → Closed candle history. Each displayed timestamp is the latest saved open time in UTC, not a guarantee of gap-free coverage. Verify each frame before using data for research.

## Delivery and persistence

The EA rotates through the four frames, sharing the three-second timer with quote delivery and reserving intervening callbacks for quotes. It waits for an acknowledged stream. History uses one request per eligible timer slot, at most 48 bars / 16 KiB. The EA rejects incomplete copies and index zero. It checks that the forming candle did not roll during the copy. Raw broker wall seconds, signed offset minutes, exact decimal OHLC, chart basis (bid or last), symbol, digits and integer tick-volume strings travel together. No balance, trading password or order instructions are involved.

POST /api/v1/mt5/candles requires the cookie-free device credential, stream ID and generation. Empty bars request the durable checkpoint. Each frame has its own revision and through timestamp (UTC epoch seconds). A batch uses the acknowledged revision. The optional v1 text response is ATC1 BARS followed by stream ID, generation, timeframe, revision and through, separated by single spaces. Use the ordinary JSON response for diagnostics. The same device and IP limits apply to quotes and history.

The server validates against UTC close time. The transaction checks active credentials and the prior revision, archives superseded rows, replaces changed candles and updates the checkpoint together. Identical retries of the latest batch return the same result. Older or competing writes receive 409. The cursor never moves backward. A restart reloads it and overlaps two recent bars when available. When caught up, the Observer probes those bars about every five minutes. An unavailable exact checkpoint stops that timeframe instead of jumping ahead. Load the missing history and confirm the offset.

## Inspection and recovery

Use the owner session with GET /api/v1/mt5/devices/{id}/candles?timeframe=M5&limit=100. Results are oldest first. Pass next as the exclusive after timestamp for the same timeframe on the next page. Limit is 1–500. A gap spans from the first expected open to the next observed open (exclusive), including across page boundaries. Gaps do not imply lost trading data. Verify weekends, holidays and maintenance against the broker calendar. No candles are synthesized. Older gaps outside the overlap require explicit re-import of the affected range through an authorized device batch. A valid historical correction can be submitted at the current revision without moving through backward.

- On timeout, 429 or 5xx, a bounded pending batch is retried with backoff. If the terminal restarts it reconstructs the next batch from the server checkpoint.
- On a revision conflict the EA refreshes the checkpoint. For other persistent rejections, verify the device, basis, session generation, clock and payload. A 503 may indicate unavailable transaction support.
- For rollback turn off EnableHistory first. The older observer continues to send snapshots. Revocation stops future uploads and preserves the owner's historical rows. Keep the history collections for review.

## Acceptance checks before rollout

Compile on desktop MT5. Compare at least 100 consecutive closed bars per frame to the same broker export, including timestamps, OHLC and tick volume. Interrupt uploads during backfill and restart. Check overlap, duplicate delivery, a corrected bar and a missing interval. On a staging replica set, interrupt a transaction before bulk write and verify that neither cursor nor revisions advance. Confirm a rotated key cannot commit a pending batch and another user cannot read the series. Check that quote receipts continue while history runs.

[CopyRates](https://www.mql5.com/en/docs/series/copyrates) · [iBarShift](https://www.mql5.com/en/docs/series/ibarshift)
