# MT5 Observer ingestion · staging guide

This API stores the latest demo observation per device. It cannot place orders or change paper accounts. The [v0.2.0 EA](mt5-observer.md) supports opt-in HTTPS delivery. The dashboard is separate.

## Enable and pair

1. Use a staging database and HTTPS API with a trusted proxy that replaces incoming forwarding headers. Configure the existing session owner. Set AUTH_MODE=session, MT5_OBSERVER_ENABLED=true and leave LIVE_TRADING_ENABLED=false. Restart the API and verify database startup and indexes. The observer flag defaults to false.
2. Use the authenticated browser client with the existing CSRF header for owner mutations. Under /api/v1/mt5, POST /devices with the JSON below. Supply the exact broker symbol for demo XAU/USD. The server checks the binding, while the EA checks instrument metadata. A device reporting demo mode does not constitute broker attestation.

```json
{"name":"Gold demo","symbol":"XAUUSD.a"}
```

3. Save the returned credential once in a protected terminal-local file. Do not put it in screenshots, chart presets, logs or Git. GET /devices lists only the current owner's devices. GET /devices/{id}/status shows current connectivity and the latest retained quote. POST /devices/{id}/rotate immediately invalidates the previous credential and stream and returns a replacement. POST /devices/{id}/revoke permanently disables this device. Pair again for a new device.
4. Use an isolated client without cookies for the two device requests below. Set Authorization to Bearer followed by a space and the complete credential. Send application/json. Do not forward credentials through redirects.

## Stream and snapshot lifecycle

- POST /streams with a random nonce of 16–128 ASCII letters, digits, underscores or hyphens. Reuse it on retry. Save the returned streamId and generation. A new nonce conflicts until the previous stream has been inactive for 60 seconds. The owner can rotate credentials for immediate takeover.
- POST /snapshots with the local observation plus streamId, generation and a positive increasing integer sequence. See mt5/Fixtures/observation.json for the local shape. Use fresh demo timestamps. Historical fixtures fail the 30-second observation window. Never refresh the quote timestamp when sending a heartbeat. Omit tick when disconnected.
- A successful response contains sequence, receivedAtUtc and duplicate. An identical retry of the latest body receives its original receipt time. Older sequences or conflicting reuse return 409. A competing update may also yield 409. Retry the exact pending snapshot once to resolve an ambiguous commit. Stop if the conflict persists and inspect the stream. Do not keep incrementing the sequence to bypass conflicts.
- A heartbeat preserves the previous tick. Status changes to delayed at 30 seconds without a receipt and offline at 60. A tick more than 15 seconds old is stale even when heartbeats arrive. Null offsets are unverified. An older tick or a change from verified to unknown time in the same stream is rejected. Correct the offset or restart with a new stream. Use the connection and quote states together.
- Maximum request size is 16 KiB for device writes. The two endpoints share 60 requests per minute per device per API process, in addition to the deployment's IP limits. Back off on 429 or 503. Pause on 401 or 403. Check the symbol, timestamps and schema on 400. Never send a trading password.

## Release checks

Run the targeted tests with npm test -- apps/api/src/mt5 apps/api/src/db/indexes.test.ts. The API tests use Fastify injection, a session resolver stub and an in-memory stand-in for the MongoDB collection.

Before enabling staging, repeat pairing, duplicate submission, concurrent writes, rotation while a write is pending and revocation against the target MongoDB instance. Check that another owner cannot read data, credentials are absent from logs, and the browser proxy preserves no-store. Verify the latest state across an API restart. No tick archive or strategy feed is produced by this release.

To roll back, revoke active devices first, disable MT5_OBSERVER_ENABLED and restart. Disabling alone preserves credentials in MongoDB. Leave the collection in place for review.
