'use client';
import { useState, useEffect } from 'react';
import { Clock3 } from 'lucide-react';
const hour = 3600000;
const cat = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Harare',
  hour: '2-digit',
  minute: '2-digit',
});
export function sessions(now: number) {
  return ['Europe/London', 'America/New_York'].map((zone) => {
    const local = new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit',
      hourCycle: 'h23',
      timeZone: zone,
    });
    // Both centres open and close on the same UTC day. Resolve the offset
    // for each candidate weekday so weekend clock changes apply on Monday.
    let day = Math.floor(now / (24 * hour)) * 24 * hour;
    for (; ; day += 24 * hour) {
      if ([0, 6].includes(new Date(day).getUTCDay())) continue;
      const noon = day + 12 * hour;
      const open = noon + (8 - Number(local.format(noon))) * hour;
      const close = open + 9 * hour;
      if (close <= now) continue;
      const active = now >= open;
      const mins = Math.ceil(((active ? close : open) - now) / 60000);
      return {
        name: zone === 'Europe/London' ? 'London' : 'New York',
        open,
        close,
        active,
        hours: cat.format(open) + '–' + cat.format(close),
        remaining: Math.floor(mins / 60) + 'h ' + (mins % 60) + 'm',
      };
    }
  });
}
export function Sessions() {
  const [now, setNow] = useState(0);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const timer = setInterval(tick, 10000);
    return () => clearInterval(timer);
  }, []);
  const rows = now ? sessions(now) : [];
  return (
    <section className="card desk-panel">
      <h2>
        <Clock3 size={18} />
        Sessions · CAT
      </h2>
      {rows.map((r) => (
        <div className="session-row" key={r.name}>
          <div>
            <strong>{r.name}</strong>
            <br />
            <span>{r.hours}</span>
          </div>
          {r.active ? <b>Closes in {r.remaining}</b> : <span>Opens in {r.remaining}</span>}
        </div>
      ))}
      {rows.length > 0 && rows.every((r) => r.active) && (
        <div className="badge">London and New York overlap</div>
      )}
      <p className="hint">Weekdays 08:00–17:00 local time. Holidays excluded from calculations.</p>
    </section>
  );
}
