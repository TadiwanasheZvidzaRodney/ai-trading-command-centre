import { z } from 'zod';

export const MAX_REPORT_BYTES = 64 * 1024 * 1024;
export const STRATEGIES = ['breakout', 'retest', 'breakout20'] as const;
export const PARTITIONS = ['train', 'holdout'] as const;
export const SCENARIOS = [
  'baseline',
  'spread-tight',
  'spread-wide',
  'slippage-stress',
  'commission-stress',
  'latency-stress',
  'stop-buffer-wide',
  'target-1R',
  'target-3R',
] as const;
export type Strategy = (typeof STRATEGIES)[number];
export type Partition = (typeof PARTITIONS)[number];
export type Scenario = (typeof SCENARIOS)[number];
const integer = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const utc = z.number().int().min(1).max(4102444800);
const millis = z.number().int().min(1).max(4102444800000);
const finite = z.number().finite().min(-1000000).max(1000000);
const evidence = z.string().min(8).max(8192).nullable();
const partition = z.enum(PARTITIONS);
const rowSchema = z
  .object({
    runId: integer.min(1).max(64),
    sequence: integer,
    kind: z.enum(STRATEGIES),
    signalTime: utc,
    session: z.enum(['00–07 UTC', '07–13 UTC', '13–21 UTC', '21–24 UTC']),
    regime: z.string().regex(/^(unknown|(up|down|range)\/(low-vol|normal-vol|high-vol))$/),
    status: z.enum(['closed', 'skipped', 'unresolved']),
    eligibility: z.array(z.string().min(1).max(120)).max(16),
    reason: z.string().min(1).max(120),
    entryTimeMs: millis.optional(),
    exitTimeMs: millis.optional(),
    netR: finite.optional(),
  })
  .superRefine((row, ctx) => {
    if (
      row.status === 'closed' &&
      (row.entryTimeMs === undefined ||
        row.exitTimeMs === undefined ||
        row.netR === undefined ||
        row.entryTimeMs < row.signalTime * 1000 ||
        row.exitTimeMs < row.entryTimeMs)
    )
      ctx.addIssue({ code: 'custom', message: 'Invalid closed trade' });
    if (row.status !== 'closed' && (row.netR !== undefined || row.exitTimeMs !== undefined))
      ctx.addIssue({ code: 'custom', message: 'Non-closed trade cannot have realized return' });
  });
const config = z.object({
  mode: z.enum(['strict', 'exploratory']),
  delayMs: integer.max(299999),
  slippageTicks: integer.max(10000),
  maxSpreadTicks: integer.min(1).max(100000),
  maxGapMs: integer.min(1000).max(300000),
  commissionPerOunce: finite.min(0),
  newsBlackoutMinutes: integer.max(360),
  costAssumptions: z.string().min(8).max(8192),
  stopBufferTicks: integer.min(1).max(10000).optional(),
  targetR: finite.min(0.25).max(10).optional(),
  offsetEvidence: evidence,
  tickEvidence: evidence,
  costEvidence: evidence,
  calendar: z
    .object({
      complete: z.literal(true),
      source: z.string().min(8).max(8192),
      startUtc: utc,
      endUtc: utc,
    })
    .nullable(),
});
const thresholds = z.object({
  minClosedPerPartition: integer.min(30),
  minObservedDays: integer.min(30),
  minProfitFactor: finite.min(1),
  maxDrawdownR: finite.positive(),
  maxUnresolvedFraction: z.number().min(0).max(0.1),
});
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const runSchema = z.object({
  id: integer.min(1).max(64),
  fromUtc: utc,
  untilUtc: utc,
  firstTickMs: millis,
  lastTickMs: millis,
  offsetMinutes: z.number().int().min(-840).max(840),
  terminalBuild: integer.min(1),
  ticks: integer.min(1).max(10000000),
  parity: z.object({ bars: integer.min(121), events: integer }),
  sourceHashes: z.object({ bars: hash, events: hash, ticks: hash, run: hash }),
});
const reportSchema = z.object({
  schema: z.literal('ATC-BENCHMARK/1'),
  symbol: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_./-]+$/),
  tickSize: z.number().finite().positive(),
  plan: z.object({ splitUtc: utc, baseline: config, thresholds }),
  embargoSeconds: z.literal(14700),
  runs: z.array(runSchema).min(1).max(64),
  partitions: z
    .array(z.object({ runId: integer.min(1).max(64), partition, fromUtc: utc, untilUtc: utc }))
    .min(2)
    .max(128),
  evaluations: z
    .array(
      z.object({
        id: z.enum(SCENARIOS),
        config,
        rows: z.object({
          train: z.array(rowSchema).max(100000),
          holdout: z.array(rowSchema).max(100000),
        }),
      }),
    )
    .length(9),
});
export type LabReport = z.infer<typeof reportSchema>;
export type LabRow = z.infer<typeof rowSchema>;

// Deliberately ignore imported aggregate metrics, qualification labels and coverage claims.
export function parseReport(text: string): LabReport {
  const invalid = () =>
    new Error(
      'Invalid or unsupported benchmark report. Export ATC-BENCHMARK/1 from Milestone 10.2.',
    );
  if (text.length > MAX_REPORT_BYTES) throw new Error('Report exceeds the 64 MB limit.');
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    throw invalid();
  }
  const parsed = reportSchema.safeParse(input);
  if (!parsed.success) throw invalid();
  const r = parsed.data;
  if (
    r.plan.splitUtc % 300 !== 0 ||
    new Set(r.evaluations.map((e) => e.id)).size !== SCENARIOS.length
  )
    throw invalid();
  const ordered = [...r.runs].sort((a, b) => a.fromUtc - b.fromUtc);
  if (
    new Set(ordered.map((x) => x.id)).size !== ordered.length ||
    ordered.some(
      (x, i) =>
        x.fromUtc >= x.untilUtc ||
        x.firstTickMs < x.fromUtc * 1000 ||
        x.lastTickMs >= x.untilUtc * 1000 ||
        x.firstTickMs > x.lastTickMs ||
        (i > 0 && x.fromUtc < ordered[i - 1]!.untilUtc),
    )
  )
    throw invalid();
  const runMap = new Map(ordered.map((x) => [x.id, x]));
  const windows = new Map<string, LabReport['partitions'][number]>();
  for (const p of r.partitions) {
    const run = runMap.get(p.runId),
      key = p.runId + ':' + p.partition;
    if (
      !run ||
      windows.has(key) ||
      p.fromUtc < run.fromUtc ||
      p.untilUtc > run.untilUtc ||
      p.fromUtc >= p.untilUtc ||
      (p.partition === 'train'
        ? p.untilUtc > r.plan.splitUtc - r.embargoSeconds
        : p.fromUtc < r.plan.splitUtc)
    )
      throw invalid();
    windows.set(key, p);
  }
  if (
    !PARTITIONS.every((p) => r.partitions.some((x) => x.partition === p)) ||
    !ordered.every((run) => r.partitions.some((p) => p.runId === run.id))
  )
    throw invalid();
  for (const run of ordered) {
    const trainEnd = Math.min(run.untilUtc, r.plan.splitUtc - r.embargoSeconds);
    const holdoutStart = Math.max(run.fromUtc, r.plan.splitUtc);
    const train = windows.get(run.id + ':train'),
      holdout = windows.get(run.id + ':holdout');
    if (
      run.fromUtc < trainEnd
        ? !train || train.fromUtc !== run.fromUtc || train.untilUtc !== trainEnd
        : train !== undefined
    )
      throw invalid();
    if (
      holdoutStart < run.untilUtc
        ? !holdout || holdout.fromUtc !== holdoutStart || holdout.untilUtc !== run.untilUtc
        : holdout !== undefined
    )
      throw invalid();
  }
  const normalize = (c: LabReport['plan']['baseline']) =>
    JSON.stringify(
      Object.entries({
        ...c,
        stopBufferTicks: c.stopBufferTicks ?? 1,
        targetR: c.targetR ?? 2,
      }).sort(([a], [b]) => a.localeCompare(b)),
    );
  const baseline = r.evaluations.find((e) => e.id === 'baseline')!;
  if (
    (r.plan.baseline.stopBufferTicks ?? 1) !== 1 ||
    (r.plan.baseline.targetR ?? 2) !== 2 ||
    (baseline.config.stopBufferTicks ?? 1) !== 1 ||
    (baseline.config.targetR ?? 2) !== 2 ||
    normalize(baseline.config) !== normalize(r.plan.baseline)
  )
    throw invalid();
  let total = 0;
  for (const e of r.evaluations) {
    if (e.id !== 'baseline' && (e.config.mode !== 'exploratory' || e.config.costEvidence !== null))
      throw invalid();
    for (const p of PARTITIONS) {
      const keys = new Set<string>();
      for (const row of e.rows[p]) {
        total++;
        const w = windows.get(row.runId + ':' + p),
          run = runMap.get(row.runId),
          key = row.runId + ':' + row.sequence;
        if (
          total > 500000 ||
          keys.has(key) ||
          !w ||
          !run ||
          row.signalTime % 300 !== 0 ||
          (e.config.mode === 'strict' && row.status === 'closed' && row.eligibility.length > 0) ||
          row.signalTime < w.fromUtc ||
          row.signalTime >= w.untilUtc ||
          (row.entryTimeMs !== undefined &&
            (row.entryTimeMs < row.signalTime * 1000 ||
              row.entryTimeMs < run.firstTickMs ||
              row.entryTimeMs > run.lastTickMs)) ||
          (row.exitTimeMs !== undefined &&
            (row.exitTimeMs > run.lastTickMs ||
              (p === 'train' && row.exitTimeMs >= r.plan.splitUtc * 1000)))
        )
          throw invalid();
        keys.add(key);
      }
    }
  }
  return r;
}

export function closedRows(rows: LabRow[]) {
  return rows
    .filter(
      (r): r is LabRow & { netR: number; exitTimeMs: number } =>
        r.status === 'closed' && r.netR !== undefined && r.exitTimeMs !== undefined,
    )
    .sort((a, b) => a.exitTimeMs - b.exitTimeMs || a.runId - b.runId || a.sequence - b.sequence);
}
export function metrics(rows: LabRow[]) {
  const closed = closedRows(rows);
  let net = 0,
    peak = 0,
    drawdown = 0,
    gain = 0,
    loss = 0,
    wins = 0;
  for (const row of closed) {
    net += row.netR;
    peak = Math.max(peak, net);
    drawdown = Math.max(drawdown, peak - net);
    if (row.netR > 0) {
      gain += row.netR;
      wins++;
    } else if (row.netR < 0) loss -= row.netR;
  }
  return {
    opportunities: rows.length,
    closed: closed.length,
    unresolved: rows.filter((r) => r.status === 'unresolved').length,
    skipped: rows.filter((r) => r.status === 'skipped').length,
    netR: closed.length ? net : null,
    expectancy: closed.length ? net / closed.length : null,
    drawdown: closed.length ? drawdown : null,
    profitFactor: loss ? gain / loss : null,
    winRate: closed.length ? (wins / closed.length) * 100 : null,
  };
}
export function curve(rows: LabRow[]) {
  let net = 0,
    peak = 0;
  return [
    { index: 0, net: 0, drawdown: 0 },
    ...closedRows(rows).map((row, i) => {
      net += row.netR;
      peak = Math.max(peak, net);
      return { index: i + 1, net, drawdown: peak - net };
    }),
  ];
}
export function coverage(report: LabReport) {
  const runs = [...report.runs].sort((a, b) => a.fromUtc - b.fromUtc),
    first = runs[0]!,
    last = runs.at(-1)!;
  const observedDays =
    (Math.max(...runs.map((r) => r.lastTickMs)) - Math.min(...runs.map((r) => r.firstTickMs))) /
    86400000;
  return {
    first: first.fromUtc,
    last: last.untilUtc,
    observedDays,
    ticks: runs.reduce((s, r) => s + r.ticks, 0),
    bars: runs.reduce((s, r) => s + r.parity.bars, 0),
    events: runs.reduce((s, r) => s + r.parity.events, 0),
    contiguous: runs.every((r, i) => !i || r.fromUtc === runs[i - 1]!.untilUtc),
    horizons: [30, 90, 180].map((days) => {
      const from = last.untilUtc - days * 86400;
      let cursor = from;
      for (const run of runs) {
        if (run.untilUtc <= cursor) continue;
        if (run.fromUtc > cursor) break;
        cursor = run.untilUtc;
      }
      return { days, from, covered: cursor >= last.untilUtc };
    }),
  };
}
export function screening(report: LabReport, kind: Strategy) {
  const baseline = report.evaluations.find((e) => e.id === 'baseline')!,
    t = report.plan.thresholds,
    c = report.plan.baseline,
    data = coverage(report);
  const reasons: string[] = [];
  if (c.mode !== 'strict') reasons.push('Baseline is exploratory.');
  if (!c.offsetEvidence || !c.tickEvidence || !c.costEvidence || !c.calendar)
    reasons.push('Independent evidence is missing.');
  if (!data.contiguous || data.observedDays < t.minObservedDays)
    reasons.push('Historical span or declared continuity is insufficient.');
  for (const p of PARTITIONS) {
    const rows = baseline.rows[p].filter((r) => r.kind === kind),
      eligible = rows.filter((r) => r.eligibility.length === 0),
      m = metrics(eligible);
    const label = p === 'train' ? 'Training' : 'Holdout';
    if (rows.some((r) => r.eligibility.some((e) => e !== 'USD news blackout')))
      reasons.push(label + ': unverified eligibility.');
    if (m.closed < t.minClosedPerPartition)
      reasons.push(label + ': insufficient eligible closed trades.');
    if (m.expectancy === null || m.expectancy <= 0)
      reasons.push(label + ': positive expectancy not established.');
    if (m.profitFactor === null || m.profitFactor < t.minProfitFactor)
      reasons.push(label + ': profit factor below threshold or unavailable.');
    if (m.drawdown === null || m.drawdown > t.maxDrawdownR)
      reasons.push(label + ': drawdown unavailable or excessive.');
    if (!m.closed || m.unresolved / (m.closed + m.unresolved) > t.maxUnresolvedFraction)
      reasons.push(label + ': unresolved fraction excessive or unavailable.');
  }
  return { passes: reasons.length === 0, reasons };
}
