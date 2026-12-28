// Prospective, frozen protocol. No live execution or broker orders.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import process from 'node:process';
import console from 'node:console';
import { DAY, readJson, writeJson, replayArchive, validateSchedule } from './atc001-archive.mjs';
import { kinds, validateConfig } from './atc001-tick-simulation.mjs';

const files = [
  'scripts/atc001-forward.mjs',
  'scripts/atc001-archive.mjs',
  'scripts/atc001-tick-simulation.mjs',
  'scripts/simulate-atc001-research.mjs',
  'scripts/verify-atc001-research.mjs',
  'mt5/Experts/ATC_Archive.mq5',
  'mt5/Include/ATC/Research/ATC001.mqh',
  'apps/api/src/mt5/atc001.ts',
];
const sha = (v) => createHash('sha256').update(v).digest('hex');
const canonical = (v) =>
  JSON.stringify(v, (_, x) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((k) => [k, x[k]]),
        )
      : x,
  );
export const fingerprints = () =>
  Object.fromEntries(files.map((f) => [f, sha(readFileSync(new URL('../' + f, import.meta.url)))]));
const thresholds = {
  minClosed: 30,
  minProfitFactor: 1.2,
  maxDrawdownR: 10,
  maxUnresolvedFraction: 0.05,
};
const evidenceFields = ['offsetEvidence', 'tickEvidence', 'costEvidence', 'calendar'];
export function register(config, offsetMinutes, now = Math.floor(Date.now() / 1000)) {
  validateConfig(config);
  assert.equal(config.mode, 'strict', 'forward must use strict mode');
  assert.equal(config.signalWindow, undefined, 'forward cannot filter signals');
  for (const field of evidenceFields)
    assert.equal(config[field], null, 'future evidence must not be prefilled');
  assert.ok(Number.isSafeInteger(now) && now > 0, 'registration time');
  assert.ok(Number.isSafeInteger(offsetMinutes) && Math.abs(offsetMinutes) <= 840, 'offset');
  const fromBroker = (Math.floor((now + offsetMinutes * 60) / DAY) + 1) * DAY;
  const schedule = validateSchedule({
    symbol: 'XAUUSD',
    offsetMinutes,
    fromBroker,
    untilBroker: fromBroker + 30 * DAY,
    chunkDays: 10,
  });
  const draft = {
    schema: 'ATC-FORWARD/1',
    detector: 'ATC-001/1.0.0',
    registeredAtUtc: now,
    startUtc: fromBroker - offsetMinutes * 60,
    endUtc: fromBroker + 30 * DAY - offsetMinutes * 60,
    schedule,
    config,
    thresholds,
    fingerprints: fingerprints(),
  };
  return { ...draft, digest: sha(canonical(draft)) };
}
export function validateRegistration(reg) {
  const { digest, ...draft } = reg;
  assert.equal(digest, sha(canonical(draft)), 'registration digest mismatch');
  assert.equal(reg.schema, 'ATC-FORWARD/1');
  const rebuilt = register(reg.config, reg.schedule.offsetMinutes, reg.registeredAtUtc);
  assert.equal(digest, rebuilt.digest, 'frozen plan or code changed');
  return reg;
}
export function screen(metrics, totalMetrics = metrics, coverageOK = false) {
  return Object.fromEntries(
    kinds.map((k) => {
      const m = metrics[k],
        total = totalMetrics[k];
      const qualified =
        coverageOK &&
        m.closed >= thresholds.minClosed &&
        m.profitFactor !== null &&
        m.profitFactor >= thresholds.minProfitFactor &&
        m.expectancyR > 0 &&
        m.realizedDrawdownR !== null &&
        m.realizedDrawdownR <= thresholds.maxDrawdownR &&
        total.opportunities > 0 &&
        total.unresolved / total.opportunities <= thresholds.maxUnresolvedFraction;
      return [k, { status: qualified ? 'candidate-for-review' : 'not-qualified', metrics: m }];
    }),
  );
}
export function evaluate(registration, now, root, evidence) {
  const reg = validateRegistration(registration);
  assert.ok(Number.isSafeInteger(now), 'evaluation time');
  if (now < reg.endUtc)
    return {
      schema: 'ATC-FORWARD-RESULT/1',
      status: 'pending',
      endUtc: reg.endUtc,
      registrationDigest: reg.digest,
    };
  assert.ok(
    evidence && Object.keys(evidence).every((k) => evidenceFields.includes(k)),
    'evidence cannot change frozen execution assumptions',
  );
  for (const field of evidenceFields)
    assert.ok(evidence[field] !== undefined && evidence[field] !== null, 'missing ' + field);
  const config = validateConfig({ ...reg.config, ...evidence });
  const buffer = config.newsBlackoutMinutes * 60;
  assert.ok(
    config.calendar.startUtc <= reg.startUtc - buffer &&
      config.calendar.endUtc >= reg.endUtc + buffer,
    'calendar does not cover registration plus blackout buffers',
  );
  const archive = replayArchive(root, reg.schedule, config);
  const coverageOK =
    archive.chunks.every((c) => c.lastTickMs - c.firstTickMs >= 6 * DAY * 1000) &&
    archive.chunks.at(-1).lastTickMs - archive.chunks[0].firstTickMs >= 26 * DAY * 1000;
  const metrics = archive.horizons.find((h) => h.days === 30 && h.available).metrics.eligible;
  const all = Object.fromEntries(
    kinds.map((k) => [
      k,
      {
        opportunities: archive.chunks.flatMap((c) => c.results).filter((r) => r.kind === k).length,
        unresolved: archive.chunks
          .flatMap((c) => c.results)
          .filter((r) => r.kind === k && r.status === 'unresolved').length,
      },
    ]),
  );
  return {
    schema: 'ATC-FORWARD-RESULT/1',
    status: 'evaluated-research-only',
    registrationDigest: reg.digest,
    observedSpanGatePassed: coverageOK,
    screening: screen(metrics, all, coverageOK),
    archive,
    limitations: [
      'Evidence is supplied, not independently certified. A local digest does not prove an independent registration timestamp.',
      'Future broker-tick replay, not live fills. No trading authorization.',
    ],
  };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [action, a, b, c, d] = process.argv.slice(2);
  if (action === 'register') {
    assert.ok(a && b && c, 'register CONFIG.json OFFSET_MINUTES REGISTRATION.json');
    const registration = register(readJson(a), Number(b));
    writeJson(c, registration);
    console.log(
      'Registered prospective UTC window',
      new Date(registration.startUtc * 1000).toISOString(),
      new Date(registration.endUtc * 1000).toISOString(),
    );
  } else if (action === 'evaluate') {
    assert.ok(a && b && c && d, 'evaluate REGISTRATION.json ARCHIVE_DIR EVIDENCE.json OUTPUT.json');
    writeJson(d, evaluate(readJson(a), Math.floor(Date.now() / 1000), b, readJson(c)));
  } else throw new Error('Expected register or evaluate');
}
