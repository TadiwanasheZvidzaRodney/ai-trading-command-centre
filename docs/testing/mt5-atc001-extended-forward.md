# Milestone 10.4 — Extended historical and prospective research

Research only. No orders, demo or real, are sent by the archive EA or offline tools.

## Historical collection

Compile ATC_Archive in MetaEditor and choose it in MT5 Strategy Tester (Single, XAUUSD, M5, Every tick based on real ticks; no optimization). Set the test dates to match ArchiveFrom/ArchiveUntil (broker midnight), the explicit broker offset in minutes, ChunkDays=10, MaxTicksPerChunk=5000000 and a unique BatchTag. Never attach it to a live chart. Export at most 180 calendar days per run. Use independently verified offset intervals; split research at offset transitions instead of assuming today's offset applies historically. The archive resets its 121-bar detector warmup and hypothetical positions at chunk boundaries, so its estimates are not identical to a continuous run. MT5 may substitute generated ticks; retain the tester journal, tick-source coverage, broker-clock evidence, calendar archive and fee schedule separately. A successful test or nonempty tick file alone does not establish the quality of every tick.

Copy the ATC-Archive-<tag> directory out of the local tester agent MQL5/Files directory. Create an explicit schedule JSON containing symbol, offsetMinutes, fromBroker and untilBroker (broker wall timestamps encoded as Unix seconds), and chunkDays. Then run:

    node scripts/atc001-archive.mjs BATCH_DIR SCHEDULE.json CONFIG.json REPORT.json

Use mt5/Fixtures/research-simulation.example.json for exploratory replay. The auditor requires every expected non-overlapping chunk, a completed manifest and canonical detector/tick-anchor parity. Every source is hashed; available trailing 30/90/180-day windows use exact chunk boundaries. Declared and actual observed span are distinct. A partial final chunk can have incomplete coverage even with a clean manifest. Inspect all first/last ticks and the journal; never treat declared coverage as actual continuous data. The archive reports independent simulated ledgers and does not upload anything. For Strategy Lab use the existing benchmark runner on the same verified chunk directories with a preselected chronological split and embargo; do not optimize on the holdout.

## Prospective protocol

Make a copy of the simulation example and change mode to strict, leaving offsetEvidence, tickEvidence, costEvidence and calendar null. Register before collecting the future period:

    node scripts/atc001-forward.mjs register CONFIG.json OFFSET_MINUTES REGISTRATION.json

This freezes the next broker-midnight-derived UTC start, 30-calendar-day end, baseline assumptions, thresholds and code fingerprints. Keep the immutable registration privately, ideally with an independent timestamp. Do not revise the frozen parameters to improve results. Before the end, evaluation remains pending. Use this registered schedule for the future broker-tick export after the observation window. If the broker changes offset or coverage is unavailable, document the failed protocol rather than rewriting the window. Keep the Observer running for operational monitoring; the Observer is not a full historical tick recorder.

Evidence JSON contains only offsetEvidence, tickEvidence, costEvidence and calendar (see simulation documentation for format). Evidence must be independently checked and cover the entire window plus news buffers; do not invent it. After the window:

    node scripts/atc001-forward.mjs evaluate REGISTRATION.json ARCHIVE_DIR EVIDENCE.json RESULT.json

Evaluation requires unchanged code and registration digest, exact chunks, strict replay, and supplied evidence. Per strategy: at least 30 eligible closed outcomes, profit factor >=1.2, positive expectancy, realized drawdown <=10R, unresolved opportunities <=5%. Missing calendar/offset/tick/cost evidence does not qualify. The calendar must cover the full registered interval plus blackout buffers; the observed first-to-last tick span must be at least six days in every ten-day chunk and 26 days overall. This span check cannot certify continuous real ticks. A candidate is only eligible for further review, not a trade recommendation or authorization. This is prospectively frozen future tick replay, not live fill validation. The local digest detects changes, not independent timestamp authenticity.
