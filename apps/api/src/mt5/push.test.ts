import { it, expect } from 'vitest';
import { allowed, endpoint } from './push.js';
import { openings } from './inbox.js';
it('restricts web push to supported HTTPS provider origins', () => {
  expect(endpoint.safeParse('https://fcm.googleapis.com/fcm/send/demo').success).toBe(true);
  for (const url of [
    'http://fcm.googleapis.com/test',
    'https://fcm.googleapis.com.example.org/send',
    'https://localhost/test',
    'https://fcm.googleapis.com:8443/test',
  ])
    expect(endpoint.safeParse(url).success).toBe(false);
});
it('honours CAT quiet hours across midnight and category opt outs', () => {
  const p = { from: '22:00', to: '06:00', categories: ['news' as const] };
  expect(allowed(p, 'news', Date.UTC(2026, 1, 1, 20))).toBe(false);
  expect(allowed(p, 'news', Date.UTC(2026, 1, 1, 3))).toBe(false);
  expect(allowed(p, 'news', Date.UTC(2026, 1, 1, 4))).toBe(true);
  expect(allowed(p, 'risk', Date.UTC(2026, 1, 1, 4))).toBe(false);
  expect(openings(Date.parse('2026-03-16T11:55:00Z'))).toEqual(['New York']);
});
