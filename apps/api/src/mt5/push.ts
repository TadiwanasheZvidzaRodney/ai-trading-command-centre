import type { FastifyInstance } from 'fastify';
import type { Db } from 'mongodb';
import webpush from 'web-push';
import { z } from 'zod';
import { hashToken } from '../auth/session.js';
import { AppError } from '../errors.js';
import { categories, notices, user, type Category } from './notices.js';

export const endpoint = z
  .string()
  .max(2048)
  .refine((value) => {
    try {
      const u = new URL(value);
      return (
        u.protocol === 'https:' &&
        !u.port &&
        !u.username &&
        !u.password &&
        !u.hash &&
        ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com'].includes(
          u.hostname,
        ) &&
        u.pathname.length > 1
      );
    } catch {
      return false;
    }
  });
const subscription = z.strictObject({
  endpoint,
  expirationTime: z.number().nullable().optional(),
  keys: z.strictObject({
    auth: z.string().regex(/^[\w-]{22}$/),
    p256dh: z.string().regex(/^[\w-]{87}$/),
  }),
});
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const options = z.strictObject({
  categories: z.array(z.enum(categories)).max(categories.length),
  from: clock,
  to: clock,
});
type Options = z.infer<typeof options>;
type Target = {
  _id: string;
  ownerId: string;
  subscription: webpush.PushSubscription;
  since: number;
  accepted?: number;
  failed?: number;
};
type Receipt = { _id: string; until: Date; attempts: number; next: number; done?: boolean };
export function allowed(p: Options, category: Category, now: number) {
  const cat = new Date(now + 7200000).toISOString().slice(11, 16);
  const quiet =
    p.from < p.to ? cat >= p.from && cat < p.to : p.from !== p.to && (cat >= p.from || cat < p.to);
  return !quiet && p.categories.includes(category);
}
export function registerPush(app: FastifyInstance, db: Db, enabled: boolean) {
  const targets = db.collection<Target>('mt5_push_devices');
  const prefs = db.collection<Options & { _id: string }>('mt5_push_preferences');
  const receipts = db.collection<Receipt>('mt5_push_receipts');
  const base = '/api/v1/mt5/push';
  const {
    ATC_VAPID_PUBLIC_KEY: publicKey,
    ATC_VAPID_PRIVATE_KEY: privateKey,
    ATC_VAPID_SUBJECT: subject,
  } = process.env;
  const vapid = publicKey && privateKey && subject ? { publicKey, privateKey, subject } : null;
  const defaults: Options = {
    categories: ['setup', 'news', 'risk', 'connection', 'review'],
    from: '00:00',
    to: '00:00',
  };
  const preferences = async (id: string) =>
    (await prefs.findOne({ _id: id }, { projection: { _id: 0 } })) ?? defaults;
  const unavailable = () =>
    new AppError(503, 'PUSH_UNAVAILABLE', 'Check push configuration and browser registration.');
  async function send(target: Target, payload: object, ttl: number) {
    if (!vapid) throw unavailable();
    const filter = { _id: target._id, ownerId: target.ownerId };
    try {
      await webpush.sendNotification(target.subscription, JSON.stringify(payload), {
        vapidDetails: vapid,
        TTL: ttl,
        timeout: 8000,
        urgency: 'high',
      });
      await targets.updateOne(filter, { $set: { accepted: Date.now() } });
      return true;
    } catch (e) {
      const code = e instanceof webpush.WebPushError ? e.statusCode : 0;
      if (code === 404 || code === 410) await targets.deleteOne(filter);
      else await targets.updateOne(filter, { $set: { failed: Date.now() } });
      return false;
    }
  }
  app.get(base, async (r, reply) => {
    reply.header('cache-control', 'no-store');
    const ownerId = user(r);
    const devices = await targets
      .find({ ownerId }, { projection: { _id: 1, accepted: 1, failed: 1 } })
      .toArray();
    return { key: vapid?.publicKey ?? null, enabled, devices, options: await preferences(ownerId) };
  });
  app.post(base + '/options', async (r) => {
    const id = user(r);
    await prefs.updateOne({ _id: id }, { $set: options.parse(r.body) }, { upsert: true });
    return { ok: true };
  });
  app.post(base, async (r) => {
    const ownerId = user(r);
    if (!enabled || !vapid) throw unavailable();
    const { endpoint, keys } = subscription.parse(r.body);
    const _id = hashToken(endpoint);
    await targets.updateOne(
      { _id, ownerId },
      { $set: { subscription: { endpoint, keys } }, $setOnInsert: { since: Date.now() } },
      { upsert: true },
    );
    await db
      .collection<{ _id: string; since: number }>('mt5_inbox_owners')
      .updateOne({ _id: ownerId }, { $setOnInsert: { since: Date.now() } }, { upsert: true });
    return { id: _id };
  });
  for (const action of ['remove', 'test']) {
    app.post(
      base + '/' + action,
      { config: { rateLimit: { max: 6, timeWindow: 60000 } } },
      async (r) => {
        const ownerId = user(r);
        const { _id } = z.strictObject({ _id: z.string().regex(/^[a-f0-9]{64}$/) }).parse(r.body);
        if (action === 'remove') {
          await targets.deleteOne({ _id, ownerId });
          return { ok: true };
        }
        const target = await targets.findOne({ _id, ownerId });
        if (
          !target ||
          !(await send(
            target,
            { title: 'ATC test', href: '/settings', expires: Date.now() + 60000 },
            60,
          ))
        )
          throw unavailable();
        return { ok: true };
      },
    );
  }
  return async (ownerId: string) => {
    if (!enabled || !vapid) return;
    const now = Date.now();
    const config = await preferences(ownerId);
    const live = await notices(db)
      .find({ ownerId, read: false, created: { $gte: now - 300000 }, expires: { $gt: now } })
      .sort({ created: -1 })
      .limit(30)
      .toArray();
    await receipts.deleteMany({ until: { $lt: new Date(now) } });
    for await (const target of targets.find({ ownerId })) {
      for (const item of live) {
        const at = Date.now();
        if (
          item.created < target.since ||
          item.expires <= at ||
          !allowed(config, item.category, at)
        )
          continue;
        const _id = hashToken(target._id + item._id);
        await receipts.updateOne(
          { _id },
          { $setOnInsert: { attempts: 0, next: 0, until: new Date(now + 86400000) } },
          { upsert: true },
        );
        const claim = await receipts.updateOne(
          { _id, done: { $ne: true }, next: { $lte: at }, attempts: { $lt: 3 } },
          { $inc: { attempts: 1 }, $set: { next: at + 30000 } },
        );
        if (!claim.matchedCount) continue;
        const ok = await send(
          target,
          { title: item.title, href: item.href, tag: item._id, expires: item.expires },
          Math.max(0, Math.min(300, Math.floor((item.expires - at) / 1000))),
        );
        if (ok) await receipts.updateOne({ _id }, { $set: { done: true } });
      }
    }
  };
}
