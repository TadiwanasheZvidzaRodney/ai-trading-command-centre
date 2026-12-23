import type { CalendarService } from '@atc/economic-calendar';
import type { Db } from 'mongodb';
import { hashToken } from '../auth/session.js';
import { AppError } from '../errors.js';
import { scan, newsGate, outcome, stats, version, type Audit, type Kind } from './atc001.js';
import type { Candle } from './history.js';
import type { ObserverService } from './service.js';

type Alert = {
  _id: string;
  ownerId: string;
  deviceId: string;
  version: string;
  fingerprint: string;
  setup: Audit;
};
const unavailable = () =>
  new AppError(503, 'MT5_SCAN_UNAVAILABLE', 'Connected M5 history required');
const digest = (data: unknown) => hashToken(JSON.stringify(data));
export function alertId(owner: string, device: string, s: Audit) {
  return digest([owner, device, version, 'M5', s.kind, s.time, s.left, s.right, s.origin]);
}
export class Scanner {
  constructor(
    private db: Db,
    private devices: Pick<ObserverService, 'read'>,
    private calendar: Pick<CalendarService, 'getCalendar'>,
    private minutes: number,
  ) {}
  async inbox(ownerId: string, devices: { id: string; name: string; state: string }[]) {
    const names = new Map(devices.filter((d) => d.state !== 'revoked').map((d) => [d.id, d.name]));
    const [rows, feed] = await Promise.all([
      names.size
        ? this.db
            .collection<Alert>('mt5_setup_alerts')
            .find({ ownerId, version, deviceId: { $in: [...names.keys()] } })
            .sort({ 'setup.time': -1 })
            .limit(25)
            .toArray()
        : [],
      this.calendar.getCalendar({ limit: 500 }).catch(() => null),
    ]);
    const now = Date.now() / 1000;
    const gate = newsGate(feed, now, this.minutes)(now);
    return {
      alerts: rows.map(({ _id, deviceId, setup }) => ({
        id: _id,
        deviceId,
        name: names.get(deviceId),
        kind: setup.kind,
        time: setup.time,
        rim: setup.rim,
      })),
      minutes: this.minutes,
      incomplete: gate === 'calendar unavailable',
      events:
        feed?.events
          .filter((e) => e.currency === 'USD' && e.impact === 'high')
          .map((e) => ({ id: e.id, title: e.title, time: Date.parse(e.scheduledAt) / 1000 }))
          .filter((e) => Number.isFinite(e.time))
          .sort((a, b) => a.time - b.time) ?? [],
    };
  }
  async recent(ownerId: string, deviceId: string) {
    const device = await this.devices.read(ownerId, deviceId);
    if (device.state !== 'connected') throw unavailable();
    const alerts = await this.db
      .collection<Alert>('mt5_setup_alerts')
      .find({ ownerId, deviceId, version })
      .sort({ 'setup.time': -1 })
      .limit(10)
      .toArray();
    return alerts.map(({ setup }) => ({
      kind: setup.kind,
      time: setup.time,
      context: setup.context,
      rim: setup.rim,
      band: setup.band,
      reason: 'Setup detected',
    }));
  }
  async run(ownerId: string, deviceId: string, online: boolean, extraCost = 0) {
    const d = await this.devices.read(ownerId, deviceId);
    const cp = d.history.M5;
    if (d.state !== 'connected' || !cp) throw unavailable();
    const scope = { ownerId, deviceId, symbol: d.symbol, timeframe: 'M5' as const };
    const count = online ? 1 : 500;
    const rows = (
      await this.db
        .collection<Candle>('mt5_candles')
        .find(scope)
        .sort({ openUtc: -1 })
        .limit(count + 120)
        .toArray()
    ).reverse();
    const last = rows.at(-1);
    if (
      !last ||
      last.openUtc !== cp.through ||
      last.openUtc + 300 > Date.now() / 1000 ||
      rows.some((r) => r.basis !== cp.basis || r.digits !== last.digits)
    )
      throw unavailable();
    const all = rows.map((r) => ({
      time: r.openUtc,
      open: +r.open,
      high: +r.high,
      low: +r.low,
      close: +r.close,
    }));
    // Keep the newest fifth out of retrospective scoring and exit lookahead.
    const holdout = online ? 0 : Math.floor(Math.min(all.length, count) / 5);
    const bars = all.slice(0, all.length - holdout);
    const sample = bars.slice(-(count - holdout));
    const start = sample[0]!.time + 300;
    const audit = scan(bars).filter((s) => s.time >= start);
    const feed = await this.calendar.getCalendar({ limit: 500 }).catch(() => null);
    const current = await this.devices.read(ownerId, deviceId);
    if (
      current.state !== 'connected' ||
      current.history.M5?.revision !== cp.revision ||
      current.symbol !== d.symbol
    )
      throw unavailable();
    const now = Date.now() / 1000;
    const gate = newsGate(feed, now, this.minutes);
    const tick = Number(current.broker?.tickSize);
    const spread = current.quote
      ? Number(current.quote.spreadPoints) * Number(current.quote.point)
      : NaN;
    const cost = spread + extraCost;
    const priceIssue =
      last.basis !== 'bid'
        ? 'bid bars required'
        : !(tick > 0 && spread >= 0)
          ? 'missing broker costs'
          : null;
    const fingerprint = digest([
      scope,
      cp.basis,
      last.digits,
      rows
        .slice(0, bars.length)
        .map((r) => [r.openUtc, r.open, r.high, r.low, r.close, r.revision]),
    ]);
    const seen = new Set<string>();
    const setups = audit
      .filter((s) => s.reason === 'setup')
      .map((s) => {
        const key = s.kind + '/' + s.time;
        const blocked = seen.has(key) ? 'overlapping setup' : (gate(s.time) ?? priceIssue);
        seen.add(key);
        const evaluate = (factor: number) =>
          blocked ? { result: blocked, r: null } : outcome(bars, s, tick, cost * factor);
        return { ...s, ...evaluate(1), stress: evaluate(2).r };
      });
    const kinds: Kind[] = ['breakout', 'retest', 'breakout20'];
    const sessions = new Set(sample.map((b) => Math.floor(b.time / 86400))).size;
    const metrics = kinds.map((kind) => {
      const group = setups.filter((s) => s.kind === kind);
      return {
        kind,
        occurrences: group.length,
        perSession: group.length / sessions,
        ...stats(group.map((s) => s.r)),
        stress: stats(group.map((s) => s.stress)).expectancy,
      };
    });
    const latest = bars.at(-1)!.time + 300;
    const blocked =
      now - last.openUtc >= 600
        ? 'delayed M5 history'
        : current.quoteState !== 'fresh'
          ? 'stale quote'
          : (gate(last.openUtc + 300) ?? gate(now) ?? priceIssue);
    const alerts = this.db.collection<Alert>('mt5_setup_alerts');
    const run = {
      ...scope,
      version,
      fingerprint,
      start,
      latest,
      online,
      holdout,
      tick: tick || null,
      cost: Number.isFinite(cost) ? cost : null,
      minutes: this.minutes,
      calendar: feed
        ? digest([
            feed.weekStart,
            feed.weekEnd,
            feed.events.map((e) => [e.currency, e.impact, e.scheduledAt]),
          ])
        : null,
      blocked,
      audit,
      setups,
      metrics,
    };
    const _id = digest([
      version,
      fingerprint,
      online,
      run.calendar,
      holdout,
      run.minutes,
      run.tick,
      run.cost,
      blocked,
      setups.map((s) => s.result),
    ]);
    await this.db
      .collection<typeof run & { _id: string }>('mt5_scans')
      .updateOne({ _id }, { $setOnInsert: { ...run, _id } }, { upsert: true });
    if (online && !blocked) {
      for (const setup of setups) {
        if (setup.kind === 'breakout20' || setup.time !== latest || setup.result !== 'pending')
          continue;
        const id = alertId(ownerId, deviceId, setup);
        await alerts.updateOne(
          { _id: id },
          { $setOnInsert: { _id: id, ownerId, deviceId, version, fingerprint, setup } },
          { upsert: true },
        );
      }
    }
    if (online) return;
    return {
      version,
      fingerprint,
      start,
      latest,
      sessions,
      metrics,
      blocked,
      cost: run.cost,
      tick: run.tick,
      observed: sample.length,
      audit,
      setups,
      holdout,
    };
  }
}
