import { evaluateGovernance } from './governance.js';
import { governanceNotices } from './governance-model.js';
import { diagnostics } from './health.js';
import { duplicateAudit } from './audit.js';
import { registerPush } from './push.js';
import type { Db } from 'mongodb';
import type { FastifyInstance } from 'fastify';
import type { CalendarService } from '@atc/economic-calendar';
import { z } from 'zod';
import { hashToken } from '../auth/session.js';
import { user, notices, type Category, type Notice } from './notices.js';
import type { PaperTradingService } from '../paper-trading/service.js';
import { Scanner } from './scanner.js';
import { ObserverService } from './service.js';
import { ledger } from './reconcile.js';
import { reviews } from './reviews.js';

const day = 86400000;
export function openings(now: number) {
  return ['Europe/London', 'America/New_York'].flatMap((timeZone) => {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hourCycle: 'h23',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'short',
    }).formatToParts(now);
    const part = (key: string) => parts.find((x) => x.type === key)?.value;
    const minutes = Number(part('hour')) * 60 + Number(part('minute'));
    return !['Sat', 'Sun'].includes(part('weekday') ?? '') && minutes >= 470 && minutes < 480
      ? [timeZone === 'Europe/London' ? 'London' : 'New York']
      : [];
  });
}
export function registerInbox(
  app: FastifyInstance,
  db: Db,
  calendar: CalendarService,
  paper: PaperTradingService,
  enabled: boolean,
) {
  const deliver = registerPush(app, db, enabled);
  const service = new ObserverService(db);
  const scanner = new Scanner(db, service, calendar, paper.riskConfig.eventBlackoutMinutes);
  const owners = db.collection<{ _id: string; since: number }>('mt5_inbox_owners');
  const store = notices(db);
  async function collect(ownerId: string) {
    const now = Date.now();
    const devices = (await service.list(ownerId)).filter((d) => d.state !== 'revoked');
    const feed = await scanner.inbox(ownerId, devices);
    const rows: Notice[] = [];
    const add = (
      category: Category,
      key: string,
      title: string,
      detail: string,
      href: string,
      expires: number,
      created = now,
    ) => {
      const _id = hashToken(JSON.stringify([ownerId, category, key]));
      rows.push({
        _id,
        ownerId,
        category,
        title,
        detail,
        href,
        expires,
        created,
        read: expires <= now,
      });
    };
    for (const s of feed.alerts) {
      const at = s.time * 1000;
      if (at > now || now - at > 7 * day) continue;
      add(
        'setup',
        s.id,
        'M5 ' + s.kind,
        s.name + ' · Rim ' + s.rim,
        '/analysis#mt5?' + new URLSearchParams({ device: s.deviceId, setup: s.id }),
        at + 300000,
        at,
      );
    }
    for (const e of feed.incomplete ? [] : feed.events) {
      const at = e.time * 1000,
        window = feed.minutes * 60000;
      if (at + window < now || at > now + Math.max(window, 3600000)) continue;
      const active = now >= at - window;
      add(
        'news',
        e.id + '/' + at + '/' + active,
        active ? 'USD blackout' : 'Upcoming USD news',
        e.title + ' · ' + new Date(at + 7200000).toISOString().slice(11, 16) + ' CAT',
        '/calendar',
        active ? at + window : at - window,
      );
    }
    const date = Math.floor((now + 7200000) / day);
    for (const name of openings(now))
      add(
        'session',
        name + date,
        name + ' opens soon',
        'Within 10 minutes',
        '/',
        (Math.floor(now / 3600000) + 1) * 3600000,
      );
    let partial = false;
    const weekly = [];
    for (const d of devices) {
      if (['offline', 'disconnected'].includes(d.state))
        add(
          'connection',
          d.id + '/' + (d.state === 'offline' ? d.receivedAtUtc : date),
          'MT5 disconnected',
          d.name,
          '/mt5',
          now + 90000,
        );
      try {
        const governance = await evaluateGovernance(db, ownerId, d.id, calendar, feed.minutes, now);
        for (const notice of governanceNotices(d.id, governance))
          add(
            'risk',
            notice.key,
            notice.title,
            d.name + ' · ' + notice.detail,
            '/mt5',
            now + 90000,
          );
        if (
          governance.blocks.some((b) =>
            [
              'storage-unavailable',
              'snapshot-conflict',
              'journal-unavailable',
              'ledger-unavailable',
              'account-invalid',
            ].includes(b),
          )
        )
          partial = true;
      } catch {
        partial = true;
      }
      try {
        const { trades, currency } = await ledger(db, ownerId, d.id);
        const current = trades.slice(-30);
        const notes = await reviews(db)
          .find({ ownerId, _id: { $in: current.map((t) => t.id) } })
          .toArray();
        const pending = current.filter((t) => !notes.some((n) => n.id === t.id));
        const latest = pending.at(-1);
        if (latest)
          add(
            'review',
            latest.id,
            'Demo review pending',
            d.name + ' · ' + pending.length + ' of last ' + current.length + ' to review',
            '/journal#challenge?device=' + encodeURIComponent(d.id),
            now + 90000,
          );
        if (new Date(now + 7200000).getUTCDay() === 0) {
          const end = Math.floor((now + 7200000) / day) * day;
          const week = trades.filter((t) => t.closed >= end - 7 * day && t.closed < end);
          if (week.length)
            weekly.push(
              d.name +
                ' · ' +
                week.length +
                ' trades · ' +
                week.reduce((s, t) => s + Number(t.net), 0).toFixed(2) +
                ' ' +
                currency,
            );
        }
      } catch {
        partial = true;
      }
    }
    if (weekly.length)
      add(
        'weekly',
        String(date),
        'Weekly demo summary',
        weekly.join(' · ') + ' · broker dates',
        '/journal#challenge',
        now + day,
      );
    try {
      const [kill, a] = await Promise.all([paper.getKillSwitch(), paper.getAccountState()]);
      const risk = (key: string, title: string) =>
        add('risk', key + '/' + date, title, 'Review paper account limits', '/paper', now + 90000);
      if (kill.enabled) risk('halt', 'Kill switch active');
      if (a.valuationStale) risk('stale', 'Paper valuation stale');
      if (a.equity <= 0) risk('equity', 'Paper equity depleted');
      if (a.openPositions.length >= paper.riskConfig.maxPositions)
        risk('positions', 'Position limit reached');
      if (a.dailyPnL <= (-a.startingBalance * paper.riskConfig.maxDailyLossPct) / 100)
        risk('daily', 'Daily loss limit reached');
    } catch {
      partial = true;
    }
    if (rows.length)
      await store.bulkWrite(
        rows.map(({ _id, detail, expires, ...rest }) => ({
          updateOne: {
            filter: { _id, ownerId },
            update: { $setOnInsert: rest, $set: { detail, expires } },
            upsert: true,
          },
        })),
      );
    await store.updateMany(
      {
        ownerId,
        category: { $in: ['risk', 'connection', 'review', 'news', 'session', 'setup'] },
        expires: { $gt: now },
        _id: { $nin: rows.map((r) => r._id) },
      },
      { $set: { expires: now, read: true } },
    );
    await store.deleteMany({ ownerId, created: { $lt: now - 30 * day } });
    return { incomplete: feed.incomplete, partial };
  }
  const pending = new Map<string, ReturnType<typeof collect>>();
  function refresh(id: string) {
    const task = pending.get(id) ?? collect(id).finally(() => pending.delete(id));
    pending.set(id, task);
    return task;
  }
  app.get('/api/v1/mt5/health', async (r, reply) => {
    reply.header('cache-control', 'no-store');
    return diagnostics(db, user(r), calendar, paper.riskConfig.eventBlackoutMinutes, enabled);
  });
  app.get(
    '/api/v1/mt5/duplicate-audit',
    { config: { rateLimit: { max: 3, timeWindow: 60000 } } },
    async (r, reply) => {
      reply.header('cache-control', 'no-store');
      return duplicateAudit(db, user(r));
    },
  );
  app.get('/api/v1/mt5/inbox', async (r, reply) => {
    reply.header('cache-control', 'no-store');
    const ownerId = user(r);
    await owners.updateOne(
      { _id: ownerId },
      { $setOnInsert: { since: Date.now() } },
      { upsert: true },
    );
    const status = await refresh(ownerId).catch(() => ({ partial: true, incomplete: true }));
    const items = await store
      .find({ ownerId }, { projection: { ownerId: 0 } })
      .sort({ created: -1 })
      .limit(100)
      .toArray();
    return { ...status, items };
  });
  app.post('/api/v1/mt5/inbox/read', async (r) => {
    const ownerId = user(r);
    const ids = z
      .strictObject({
        ids: z
          .array(z.string().regex(/^[a-f0-9]{64}$/))
          .min(1)
          .max(100),
      })
      .parse(r.body).ids;
    await store.updateMany({ ownerId, _id: { $in: ids } }, { $set: { read: true } });
    return { ok: true };
  });
  if (enabled) {
    let running = false;
    const tick = async () => {
      if (running) return;
      running = true;
      try {
        for await (const owner of owners.find({})) {
          try {
            await refresh(owner._id);
            await deliver(owner._id);
          } catch {
            app.log.warn('Observer notification refresh failed');
          }
        }
      } catch {
        app.log.warn('Observer notification worker unavailable');
      } finally {
        running = false;
      }
    };
    const timer = setInterval(() => void tick(), 30000);
    timer.unref();
    app.addHook('onClose', async () => {
      clearInterval(timer);
    });
  }
}
