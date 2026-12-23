import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { it, vi, expect } from 'vitest';
it('suppresses expired payloads and routes only same-origin notification clicks', () => {
  const showNotification = vi.fn(),
    openWindow = vi.fn();
  const handlers: Record<string, (e: unknown) => void> = {};
  const self = {
    registration: { showNotification },
    clients: { openWindow },
    location: { origin: 'https://example.org' },
    addEventListener: (event: string, fn: (e: unknown) => void) => {
      handlers[event] = fn;
    },
  };
  runInNewContext(readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8'), {
    self,
    URL,
  });
  const send = (href: string, expires: number) =>
    handlers.push!({ data: { json: () => ({ title: 'ATC', href, expires }) }, waitUntil: vi.fn() });
  send('/analysis', 0);
  send('https://example.net', Date.now() + 60000);
  expect(showNotification).not.toHaveBeenCalled();
  send('/analysis#mt5', Date.now() + 60000);
  expect(showNotification).toHaveBeenCalledTimes(1);
  const data = showNotification.mock.calls[0]![1].data;
  const click = () =>
    handlers.notificationclick!({ notification: { data, close: vi.fn() }, waitUntil: vi.fn() });
  click();
  expect(openWindow).toHaveBeenCalledWith('https://example.org/analysis#mt5');
  data.expires = 0;
  click();
  expect(openWindow).toHaveBeenLastCalledWith('/');
});
