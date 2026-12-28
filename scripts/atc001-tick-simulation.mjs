// Offline research only. No broker/HTTP integrations or order actions.
import assert from 'node:assert/strict';

export const kinds = ['breakout', 'retest', 'breakout20'];
const BAR_MS = 300000;
const EXIT_MS = 48 * BAR_MS;
const finite = (x) => typeof x === 'number' && Number.isFinite(x);
const integer = (x, min, max) => Number.isSafeInteger(x) && x >= min && x <= max;
const evidence = (x) => typeof x === 'string' && x.trim().length >= 8;
export function validateConfig(c) {
  assert.ok(c && ['strict', 'exploratory'].includes(c.mode), 'explicit simulation mode required');
  assert.ok(integer(c.delayMs, 0, 299999), 'delayMs');
  assert.ok(integer(c.slippageTicks, 0, 10000), 'slippageTicks');
  assert.ok(integer(c.maxSpreadTicks, 1, 100000), 'maxSpreadTicks');
  assert.ok(integer(c.maxGapMs, 1000, BAR_MS), 'maxGapMs');
  assert.ok(finite(c.commissionPerOunce) && c.commissionPerOunce >= 0, 'commissionPerOunce');
  assert.ok(integer(c.stopBufferTicks ?? 1, 1, 10000), 'stopBufferTicks');
  assert.ok(
    finite(c.targetR ?? 2) && (c.targetR ?? 2) >= 0.25 && (c.targetR ?? 2) <= 10,
    'targetR',
  );
  if (c.signalWindow !== undefined) {
    const w = c.signalWindow;
    assert.ok(
      w &&
        integer(w.fromUtc, 1, Number.MAX_SAFE_INTEGER) &&
        integer(w.untilUtc, w.fromUtc + 1, Number.MAX_SAFE_INTEGER),
      'signalWindow',
    );
  }
  assert.ok(integer(c.newsBlackoutMinutes, 0, 360), 'newsBlackoutMinutes');
  assert.ok(evidence(c.costAssumptions), 'cost assumptions required');
  for (const field of ['offsetEvidence', 'tickEvidence', 'costEvidence'])
    assert.ok(c[field] === null || evidence(c[field]), field + ' must be null or evidence');
  if (c.calendar !== null) {
    const x = c.calendar;
    assert.ok(
      x && x.complete === true && evidence(x.source),
      'complete archived calendar required',
    );
    assert.ok(
      integer(x.startUtc, 1, Number.MAX_SAFE_INTEGER) &&
        integer(x.endUtc, x.startUtc + 1, Number.MAX_SAFE_INTEGER),
      'calendar bounds (UTC seconds)',
    );
    assert.ok(Array.isArray(x.events) && x.events.length <= 100000, 'calendar events');
    for (const e of x.events)
      assert.ok(
        integer(e.timeUtc, x.startUtc, x.endUtc - 1) &&
          /^[A-Z]{3}$/.test(e.currency) &&
          ['low', 'medium', 'high'].includes(e.impact),
        'calendar event',
      );
  }
  return c;
}
function eligibility(time, config) {
  const reasons = [];
  if (!config.offsetEvidence) reasons.push('historical UTC unverified');
  if (!config.tickEvidence) reasons.push('real tick coverage unverified');
  if (!config.costEvidence) reasons.push('historical cost assumptions unverified');
  const c = config.calendar,
    w = config.newsBlackoutMinutes * 60;
  if (!c || time - w < c.startUtc || time + w >= c.endUtc)
    reasons.push('calendar coverage unavailable');
  if (
    c &&
    c.events.some(
      (e) => e.currency === 'USD' && e.impact === 'high' && Math.abs(e.timeUtc - time) <= w,
    )
  )
    reasons.push('USD news blackout');
  return reasons;
}
function session(time) {
  const hour = Math.floor((time % 86400) / 3600);
  return hour < 7 ? '00–07 UTC' : hour < 13 ? '07–13 UTC' : hour < 21 ? '13–21 UTC' : '21–24 UTC';
}
export function summarize(rows) {
  const done = rows
    .filter((r) => r.status === 'closed')
    .sort((a, b) => a.exitTimeMs - b.exitTimeMs || a.sequence - b.sequence);
  let total = 0,
    gain = 0,
    loss = 0,
    peak = 0,
    drawdown = 0,
    streak = 0,
    longest = 0,
    wins = 0;
  for (const r of done) {
    total += r.netR;
    if (r.netR > 0) {
      gain += r.netR;
      wins++;
    }
    if (r.netR < 0) {
      loss -= r.netR;
      streak++;
      longest = Math.max(longest, streak);
    } else streak = 0;
    peak = Math.max(peak, total);
    drawdown = Math.max(drawdown, peak - total);
  }
  return {
    opportunities: rows.length,
    closed: done.length,
    skipped: rows.filter((r) => r.status === 'skipped').length,
    unresolved: rows.filter((r) => r.status === 'unresolved').length,
    wins,
    netR: done.length ? total : null,
    expectancyR: done.length ? total / done.length : null,
    profitFactor: loss ? gain / loss : null,
    realizedDrawdownR: done.length ? drawdown : null,
    longestLosingStreak: done.length ? longest : null,
  };
}

// bars/anchors and signals are canonical-parity checked by the caller. Ticks are streamed
// in original event order (equal timestamps are legal). Each signal kind has its own
// one-position-at-a-time hypothetical ledger; no combined portfolio is implied.
export async function simulate({
  anchors,
  signals,
  ticks,
  tickSize,
  config,
  fromMs,
  untilMs,
  expectedTicks,
}) {
  validateConfig(config);
  assert.ok(finite(tickSize) && tickSize > 0, 'broker tick size');
  assert.ok(
    integer(fromMs, 1, Number.MAX_SAFE_INTEGER) &&
      integer(untilMs, fromMs + 1, Number.MAX_SAFE_INTEGER),
  );
  assert.ok(integer(expectedTicks, 1, 10000000), 'tick export count');
  const toUnits = (p) => {
    assert.ok(finite(p) && p > 0, 'invalid tick price');
    const u = Math.round(p / tickSize);
    assert.ok(
      Number.isSafeInteger(u) && Math.abs(p / tickSize - u) < 1e-6,
      'price not on broker tick grid',
    );
    return u;
  };
  const at = new Map();
  const results = [];
  for (const s of signals) {
    if (
      config.signalWindow &&
      (s.time < config.signalWindow.fromUtc || s.time >= config.signalWindow.untilUtc)
    )
      continue;
    assert.ok(
      kinds.includes(s.kind) &&
        integer(s.time, 1, Number.MAX_SAFE_INTEGER) &&
        finite(s.floor) &&
        s.floor > 0,
    );
    const row = {
      sequence: results.length,
      kind: s.kind,
      signalTime: s.time,
      context: s.context,
      session: session(s.time),
      floor: s.floor,
      eligibility: eligibility(s.time, config),
      status: 'pending',
    };
    results.push(row);
    const group = at.get(s.time) ?? [];
    group.push(row);
    at.set(s.time, group);
  }
  const active = new Map();
  const terminal = (r, status, reason) => {
    r.status = status;
    r.reason = reason;
    active.delete(r.kind);
  };
  const skip = (r, reason) => {
    r.status = 'skipped';
    r.reason = reason;
  };
  function update(r, tick, bid, ask) {
    if (r.status === 'pending') {
      if (tick.timeMs >= r.signalTime * 1000 + BAR_MS) {
        terminal(r, 'skipped', 'entry window expired');
        return;
      }
      if (tick.timeMs < r.due) return;
      r.eligibility = [
        ...new Set([...r.eligibility, ...eligibility(Math.floor(tick.timeMs / 1000), config)]),
      ];
      if (
        r.eligibility.includes('USD news blackout') ||
        (config.mode === 'strict' && r.eligibility.length)
      ) {
        terminal(r, 'skipped', 'eligibility blocked');
        return;
      }
      if (ask - bid > config.maxSpreadTicks) {
        terminal(r, 'skipped', 'spread limit');
        return;
      }
      const stop = Math.floor(r.floor / tickSize + 1e-8) - (config.stopBufferTicks ?? 1);
      const entry = ask + config.slippageTicks;
      if (stop <= 0 || bid <= stop || entry <= stop) {
        terminal(r, 'skipped', 'invalid entry');
        return;
      }
      const risk = entry - stop;
      r.status = 'open';
      r.entryTimeMs = tick.timeMs;
      r.entryPrice = entry * tickSize;
      r.entrySpreadTicks = ask - bid;
      r.stopPrice = stop * tickSize;
      const target = entry + Math.ceil((config.targetR ?? 2) * risk);
      r.targetPrice = target * tickSize;
      r.entryUnits = entry;
      r.stopUnits = stop;
      r.targetUnits = target;
      r.riskUnits = risk;
      return;
    }
    let reason = null;
    if (bid <= r.stopUnits) reason = 'stop';
    else if (bid >= r.targetUnits) reason = 'target';
    else if (tick.timeMs >= r.signalTime * 1000 + EXIT_MS) reason = 'expiry';
    if (!reason) return;
    // A stop can gap adversely; targets never receive optimistic price improvement.
    const exit = (reason === 'target' ? Math.min(bid, r.targetUnits) : bid) - config.slippageTicks;
    if (exit <= 0) {
      terminal(r, 'unresolved', 'invalid exit quote');
      return;
    }
    r.exitTimeMs = tick.timeMs;
    r.exitPrice = exit * tickSize;
    r.grossR = (exit - r.entryUnits) / r.riskUnits;
    r.netR =
      ((exit - r.entryUnits) * tickSize - config.commissionPerOunce) / (r.riskUnits * tickSize);
    terminal(r, 'closed', reason);
  }
  let index = 0,
    count = 0,
    firstTickMs = null,
    previous = null;
  for await (const tick of ticks) {
    const t = tick.timeMs;
    if (firstTickMs === null) firstTickMs = t;
    assert.ok(
      integer(t, fromMs, untilMs - 1) && (previous === null || t >= previous),
      'tick order/range',
    );
    const bid = toUnits(tick.bid),
      ask = toUnits(tick.ask);
    assert.ok(ask >= bid, 'crossed tick');
    count++;
    assert.ok(count <= expectedTicks, 'tick count exceeds manifest');
    if (previous !== null && t - previous > config.maxGapMs) {
      for (const r of active.values()) terminal(r, 'unresolved', 'tick coverage gap');
    }
    for (const r of active.values()) update(r, tick, bid, ask);
    const a = anchors[index];
    if (a && t > a.tickTimeMs) throw new Error('missing first observed bar tick');
    if (a && a.adjacent && t >= (a.time + 300) * 1000 && t < a.tickTimeMs)
      throw new Error('bar anchor is not first observed tick');
    if (a && t === a.tickTimeMs) {
      assert.equal(bid, toUnits(a.bid), 'bar anchor bid mismatch');
      assert.equal(ask, toUnits(a.ask), 'bar anchor ask mismatch');
      index++;
      const seen = new Set();
      for (const r of at.get(a.time + 300) ?? []) {
        if (seen.has(r.kind)) {
          skip(r, 'duplicate signal kind/time');
          continue;
        }
        seen.add(r.kind);
        if (!a.adjacent || t >= (a.time + 600) * 1000) {
          skip(r, 'non-adjacent entry tick');
          continue;
        }
        if (active.has(r.kind)) {
          skip(r, 'existing hypothetical position');
          continue;
        }
        if (
          r.eligibility.includes('USD news blackout') ||
          (config.mode === 'strict' && r.eligibility.length)
        ) {
          skip(r, 'eligibility blocked');
          continue;
        }
        r.due = t + config.delayMs;
        active.set(r.kind, r);
        update(r, tick, bid, ask);
      }
    }
    previous = t;
  }
  assert.equal(count, expectedTicks, 'tick export count mismatch');
  assert.equal(index, anchors.length, 'unmatched bar anchors');
  for (const r of active.values()) terminal(r, 'unresolved', 'end of tick coverage');
  assert.ok(
    results.every((r) => !['pending', 'open'].includes(r.status)),
    'unmatched signal',
  );
  const group = (rows) =>
    Object.fromEntries(kinds.map((kind) => [kind, summarize(rows.filter((r) => r.kind === kind))]));
  const eligible = results.filter((r) => r.eligibility.length === 0);
  return {
    ticks: count,
    firstTickMs,
    lastTickMs: previous,
    matchedAnchors: index,
    metrics: {
      exploratory: config.mode === 'exploratory' ? group(results) : null,
      eligible: group(eligible),
    },
    sessions: Object.fromEntries(
      ['00–07 UTC', '07–13 UTC', '13–21 UTC', '21–24 UTC'].map((s) => [
        s,
        {
          exploratory:
            config.mode === 'exploratory' ? group(results.filter((r) => r.session === s)) : null,
          eligible: group(eligible.filter((r) => r.session === s)),
        },
      ]),
    ),
    results,
  };
}
