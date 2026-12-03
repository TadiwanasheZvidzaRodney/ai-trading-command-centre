import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import { request as httpRequest } from 'node:http';
import { describe, expect, it } from 'vitest';
import { registerPrivateAccess } from './plugin.js';

async function privateApp() {
  const app = Fastify({ logger: false, trustProxy: false });
  await app.register(cookie);
  expect(registerPrivateAccess).toBeTypeOf('function');
  await registerPrivateAccess(app, {
    origin: 'http://localhost:3001',
    port: 4001,
    resolveSession: async (token) => token === 'valid-session'
      ? { mode: 'session', user: { id: 'owner', username: 'owner' } }
      : null,
  });
  app.get('/private/items', async (request) => ({ user: request.auth?.user.id }));
  app.post('/private/items', async () => ({ ok: true }));
  return app;
}

const headers = {
  host: 'localhost:4001',
  origin: 'http://localhost:3001',
  cookie: 'atc_session=valid-session; atc_csrf=valid-csrf',
};

describe('private listener access', () => {
  it('accepts a direct authenticated request from the configured browser origin', async () => {
    const app = await privateApp();
    try {
      const response = await app.inject({
        method: 'GET', url: '/private/items', headers, remoteAddress: '127.0.0.1',
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ user: 'owner' });
      expect(response.headers['access-control-allow-origin']).toBe('http://localhost:3001');
    } finally { await app.close(); }
  });

  it.each([
    ['untrusted origin', { ...headers, origin: 'https://attacker.example' }, '127.0.0.1'],
    ['wrong host', { ...headers, host: 'attacker.example:4001' }, '127.0.0.1'],
    ['forwarded request', { ...headers, 'x-forwarded-for': '203.0.113.1' }, '127.0.0.1'],
    ['remote socket', headers, '203.0.113.1'],
  ])('rejects a %s', async (_label, requestHeaders, remoteAddress) => {
    const app = await privateApp();
    try {
      const response = await app.inject({
        method: 'GET', url: '/private/items', headers: requestHeaders, remoteAddress,
      });
      expect(response.statusCode).toBe(403);
    } finally { await app.close(); }
  });

  it('requires an authenticated session and a matching CSRF token for writes', async () => {
    const app = await privateApp();
    try {
      const anonymous = await app.inject({
        method: 'GET', url: '/private/items', headers: { ...headers, cookie: '' },
        remoteAddress: '127.0.0.1',
      });
      expect(anonymous.statusCode).toBe(401);
      const missingCsrf = await app.inject({
        method: 'POST', url: '/private/items', headers, remoteAddress: '127.0.0.1',
      });
      expect(missingCsrf.statusCode).toBe(403);
      const wrongCsrf = await app.inject({
        method: 'POST', url: '/private/items',
        headers: { ...headers, 'x-csrf-token': 'wrong' }, remoteAddress: '127.0.0.1',
      });
      expect(wrongCsrf.statusCode).toBe(403);
      const valid = await app.inject({
        method: 'POST', url: '/private/items',
        headers: { ...headers, 'x-csrf-token': 'valid-csrf' }, remoteAddress: '127.0.0.1',
      });
      expect(valid.statusCode).toBe(200);
    } finally { await app.close(); }
  });

  it('handles a trusted browser preflight without exposing untrusted origins', async () => {
    const app = await privateApp();
    try {
      const preflight = await app.inject({
        method: 'OPTIONS', url: '/private/items',
        headers: { host: headers.host, origin: headers.origin },
        remoteAddress: '127.0.0.1',
      });
      expect(preflight.statusCode).toBe(204);
      expect(preflight.headers['access-control-allow-credentials']).toBe('true');
      expect(preflight.headers['access-control-allow-headers']).toContain('X-CSRF-Token');
      expect(preflight.headers['access-control-allow-headers']).toContain('X-Knowledge-Type');
      expect(preflight.headers['access-control-allow-headers']).toContain('X-Knowledge-Consent');
      const rejected = await app.inject({
        method: 'OPTIONS', url: '/private/items',
        headers: { host: headers.host, origin: 'https://attacker.example' },
        remoteAddress: '127.0.0.1',
      });
      expect(rejected.statusCode).toBe(403);
      expect(rejected.headers['access-control-allow-origin']).toBeUndefined();
    } finally { await app.close(); }
  });

  it('does not expose session-store errors to the browser', async () => {
    const app = Fastify({ logger: false, trustProxy: false });
    await app.register(cookie);
    await registerPrivateAccess(app, {
      origin: headers.origin,
      port: 4001,
      resolveSession: async () => { throw new Error('private database details'); },
    });
    app.get('/private/items', async () => ({ ok: true }));
    try {
      const response = await app.inject({
        method: 'GET', url: '/private/items', headers, remoteAddress: '127.0.0.1',
      });
      expect(response.body).not.toContain('private database details');
      expect(response.statusCode).toBe(503);
    } finally { await app.close(); }
  });

  it('enforces access over an actual loopback socket', async () => {
    const app = Fastify({ logger: false, trustProxy: false });
    await app.register(cookie);
    const options = {
      origin: headers.origin,
      port: 0,
      resolveSession: async (token: string) => token === 'valid-session'
        ? { mode: 'session' as const, user: { id: 'owner', username: 'owner' } }
        : null,
    };
    await registerPrivateAccess(app, options);
    app.get('/private/items', async () => ({ ok: true }));
    try {
      await app.listen({ host: '127.0.0.1', port: 0 });
      const address = app.server.address();
      expect(address).not.toBeNull();
      if (!address || typeof address === 'string') throw new Error('Expected TCP address');
      expect(address.address).toBe('127.0.0.1');
      options.port = address.port;
      const status = await new Promise<number | undefined>((resolve, reject) => {
        const request = httpRequest({
          hostname: '127.0.0.1', port: address.port, path: '/private/items',
          headers: { ...headers, host: `localhost:${address.port}` },
        }, (response) => {
          response.resume();
          response.on('end', () => resolve(response.statusCode));
        });
        request.on('error', reject);
        request.end();
      });
      expect(status).toBe(200);
    } finally { await app.close(); }
  });
});
