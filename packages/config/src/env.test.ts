import { describe, expect, it } from 'vitest';
import { createEnv, DEV_SESSION_SECRET } from './env.js';

const base = {
  NODE_ENV: 'test',
  MONGODB_URI: 'mongodb://localhost:27017',
  SESSION_SECRET: 'test-session-secret-at-least-32-characters-long',
  AUTH_MODE: 'disabled',
  LIVE_TRADING_ENABLED: 'false',
};

describe('environment validation', () => {
  it('accepts a minimal test configuration', () => {
    const env = createEnv(base);
    expect(env.API_PORT).toBe(4000);
    expect(env.PORT).toBeUndefined();
    expect(env.TRADING_MODE).toBe('research');
    expect(env.MARKET_DATA_QUOTE_PROVIDER).toBe('swissquote');
    expect(env.PRIVATE_KNOWLEDGE_ENABLED).toBe(false);
  });

  it('refuses private knowledge when session authentication is disabled', () => {
    expect(() => createEnv({ ...base, PRIVATE_KNOWLEDGE_ENABLED: 'true' }))
      .toThrow(/private knowledge.*session/i);
  });

  it('refuses private knowledge when browser and API cookie hosts do not match', () => {
    expect(() => createEnv({
      ...base,
      PRIVATE_KNOWLEDGE_ENABLED: 'true',
      AUTH_MODE: 'session',
      AUTH_USERNAME: 'owner',
      AUTH_PASSWORD_HASH: `$2b$12$${'a'.repeat(53)}`,
      WEB_URL: 'http://localhost:3001',
      API_URL: 'http://127.0.0.1:4000',
    })).toThrow(/private knowledge.*localhost/i);
  });

  it('accepts private knowledge for authenticated localhost development', () => {
    const env = createEnv({
      ...base,
      PRIVATE_KNOWLEDGE_ENABLED: 'true',
      AUTH_MODE: 'session',
      AUTH_USERNAME: 'owner',
      AUTH_PASSWORD_HASH: `$2b$12$${'a'.repeat(53)}`,
      WEB_URL: 'http://localhost:3001',
      API_URL: 'http://localhost:4000',
      API_HOST: '127.0.0.1',
    });
    expect(env.PRIVATE_KNOWLEDGE_ENABLED).toBe(true);
    expect(env.PRIVATE_KNOWLEDGE_PORT).toBe(4001);
  });

  it('refuses private knowledge when the session API is exposed beyond loopback', () => {
    expect(() => createEnv({
      ...base,
      PRIVATE_KNOWLEDGE_ENABLED: 'true',
      AUTH_MODE: 'session',
      AUTH_USERNAME: 'owner',
      AUTH_PASSWORD_HASH: `$2b$12$${'a'.repeat(53)}`,
      WEB_URL: 'http://localhost:3001',
      API_URL: 'http://localhost:4000',
      API_HOST: '0.0.0.0',
    })).toThrow(/private knowledge.*127\.0\.0\.1/i);
  });

  it.each([
    { PRIVATE_KNOWLEDGE_PORT: '4000' },
    { PRIVATE_KNOWLEDGE_PORT: '3001' },
    { PORT: '4001' },
  ])('refuses a private listener port that conflicts with the API or browser', (overrides) => {
    expect(() => createEnv({
      ...base,
      PRIVATE_KNOWLEDGE_ENABLED: 'true',
      AUTH_MODE: 'session',
      AUTH_USERNAME: 'owner',
      AUTH_PASSWORD_HASH: `$2b$12$${'a'.repeat(53)}`,
      WEB_URL: 'http://localhost:3001',
      API_URL: 'http://localhost:4000',
      API_HOST: '127.0.0.1',
      ...overrides,
    })).toThrow(/private knowledge.*port/i);
  });

  it('refuses private knowledge if the configured API URL cannot reach the session listener', () => {
    expect(() => createEnv({
      ...base,
      PRIVATE_KNOWLEDGE_ENABLED: 'true',
      AUTH_MODE: 'session',
      AUTH_USERNAME: 'owner',
      AUTH_PASSWORD_HASH: `$2b$12$${'a'.repeat(53)}`,
      WEB_URL: 'http://localhost:3001',
      API_URL: 'http://localhost:4999',
      API_HOST: '127.0.0.1',
    })).toThrow(/private knowledge.*API_URL.*port/i);
  });

  it('accepts the platform-provided port', () => {
    expect(createEnv({ ...base, PORT: '10000' }).PORT).toBe(10000);
    expect(() => createEnv({ ...base, PORT: '70000' })).toThrow(/PORT/);
  });

  it('parses RSS feeds into an array', () => {
    const env = createEnv({
      ...base,
      NEWS_RSS_FEEDS: 'https://example.com/a.xml, https://example.com/b.xml',
    });
    expect(env.NEWS_RSS_FEEDS).toEqual(['https://example.com/a.xml', 'https://example.com/b.xml']);
  });

  it('rejects an invalid timezone', () => {
    expect(() => createEnv({ ...base, DEFAULT_TIMEZONE: 'Mars/Olympus' })).toThrow(
      /DEFAULT_TIMEZONE/,
    );
  });

  it('rejects live trading', () => {
    expect(() => createEnv({ ...base, LIVE_TRADING_ENABLED: 'true' })).toThrow(/Live trading/);
  });

  it('rejects auth disabled in production', () => {
    expect(() =>
      createEnv({
        ...base,
        NODE_ENV: 'production',
        SESSION_SECRET: 'a-production-secret-that-is-long-enough-123',
      }),
    ).toThrow(/AUTH_MODE/);
  });

  it('rejects the development secret in production', () => {
    expect(() =>
      createEnv({
        ...base,
        NODE_ENV: 'production',
        AUTH_MODE: 'session',
        AUTH_USERNAME: 'owner',
        AUTH_PASSWORD_HASH: '$2b$12$abcdefghijklmnopqrstuvABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
        SESSION_SECRET: DEV_SESSION_SECRET,
      }),
    ).toThrow(/SESSION_SECRET/);
  });

  it('requires a bcrypt hash when session auth is enabled', () => {
    expect(() =>
      createEnv({
        ...base,
        AUTH_MODE: 'session',
        AUTH_USERNAME: 'owner',
        AUTH_PASSWORD_HASH: 'plaintext',
      }),
    ).toThrow(/AUTH_PASSWORD_HASH/);
  });

  it('requires provider credentials when a keyed provider is selected', () => {
    expect(() => createEnv({ ...base, MARKET_DATA_CANDLE_PROVIDER: 'twelvedata' })).toThrow(
      /TWELVE_DATA/,
    );
    expect(() => createEnv({ ...base, MARKET_DATA_QUOTE_PROVIDER: 'oanda' })).toThrow(/OANDA/);
  });

  it('requires an AI key and model for hosted providers', () => {
    expect(() => createEnv({ ...base, AI_PROVIDER: 'gemini' })).toThrow(/AI_API_KEY/);
    expect(() => createEnv({ ...base, AI_PROVIDER: 'ollama' })).toThrow(/AI_MODEL/);
  });

  it('requires a base URL for the OpenAI-compatible provider', () => {
    expect(() =>
      createEnv({
        ...base,
        AI_PROVIDER: 'openai-compatible',
        AI_API_KEY: 'key',
        AI_MODEL: 'gpt-4.1-mini',
      }),
    ).toThrow(/AI_BASE_URL/);
  });

  it.each([
    ['AI_API_KEY', '   '],
    ['AI_MODEL', '   '],
    ['AI_BASE_URL', 'https://user:password@gateway.example/v1'],
    ['AI_BASE_URL', 'https://gateway.example/v1?token=secret'],
    ['AI_BASE_URL', 'https://gateway.example/v1?'],
    ['AI_BASE_URL', 'https://gateway.example/v1#fragment'],
    ['AI_BASE_URL', 'https://gateway.example/v1#'],
  ])('rejects unsafe or blank OpenAI configuration in %s', (field, value) => {
    expect(() => createEnv({
      ...base,
      AI_PROVIDER: 'openai-compatible',
      AI_BASE_URL: 'https://api.openai.com/v1',
      AI_API_KEY: 'test-key',
      AI_MODEL: 'test-model',
      [field]: value,
    })).toThrow(new RegExp(field));
  });
});
