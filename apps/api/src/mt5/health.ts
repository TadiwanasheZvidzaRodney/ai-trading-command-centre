import type { Db } from 'mongodb';
import type { CalendarService } from '@atc/economic-calendar';
import { ObserverService } from './service.js';
import { ledger } from './reconcile.js';
import { newsGate, version } from './atc001.js';
type Scan = {
  ownerId: string;
  deviceId: string;
  version: string;
  online: boolean;
  blocked: string | null;
  latest: number;
};
export async function diagnostics(
  db: Db,
  ownerId: string,
  calendar: CalendarService,
  minutes: number,
  enabled: boolean,
) {
  await db.command({ ping: 1 });
  const [devices, feed, push] = await Promise.all([
    new ObserverService(db).list(ownerId),
    calendar.getCalendar({ limit: 500 }).catch(() => null),
    db.collection('mt5_push_devices').countDocuments({ ownerId }),
  ]);
  const now = Date.now();
  const rows = await Promise.all(
    devices
      .filter((d) => d.state !== 'revoked')
      .map(async (d) => {
        const [scan, book] = await Promise.all([
          db
            .collection<Scan>('mt5_scans')
            .findOne({ ownerId, deviceId: d.id, online: true, version }, { sort: { latest: -1 } }),
          ledger(db, ownerId, d.id).catch(() => null),
        ]);
        const through = d.history.M5?.through;
        const age = through === undefined ? null : now - (through + 300) * 1000;
        const current = age !== null && age >= 0 && age < 300000;
        const scanner = !scan
          ? 'No scan recorded'
          : !current || scan.latest !== (through ?? 0) + 300
            ? 'Behind or stale'
            : (scan.blocked ?? 'Last bar scanned');
        return {
          id: d.id,
          name: d.name,
          state: d.state,
          age: d.ageMs,
          quote: d.quoteState,
          quoteAge: d.quoteAgeMs,
          through,
          scanner,
          closed: book?.trades.length ?? null,
          synced: book?.received ?? null,
        };
      }),
  );
  return {
    rows,
    push,
    enabled,
    calendar: newsGate(feed, now / 1000, minutes)(now / 1000) ?? 'Current',
    checked: now,
  };
}
