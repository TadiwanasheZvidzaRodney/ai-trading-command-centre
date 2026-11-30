import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeminiProvider, OllamaProvider, OpenAICompatibleProvider } from '../providers/index.js';
import { AIAnalysisService } from '../service.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('explicit provider configuration', () => {
  it.each([
    ['disabled', []],
    ['gemini', ['gemini']],
    ['ollama', ['ollama']],
    ['openai-compatible', ['openai-compatible']],
  ] as const)('registers only %s', (provider, expected) => {
    const service = new AIAnalysisService({
      provider,
      geminiApiKey: 'gemini-key',
      ollamaModel: 'local-model',
      openaiApiKey: 'gateway-key',
      openaiBaseUrl: 'https://gateway.example/v1',
      openaiModel: 'gateway-model',
    });
    expect(service.getAvailableProviders()).toEqual(expected);
  });
});

describe('OpenAI-compatible provider', () => {
  const options = {
    baseUrl: 'https://gateway.example/v1/',
    apiKey: 'test-key',
    model: 'test-model',
    timeoutMs: 1234,
  };

  it('sends configured chat completions and returns the assistant text', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        Response.json({ choices: [{ message: { content: 'Evidence-based report' } }] }),
      );
    vi.stubGlobal('fetch', fetchMock);
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const result = await new OpenAICompatibleProvider(options).analyze('Evidence', 0.3);

    expect(result).toBe('Evidence-based report');
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://gateway.example/v1/chat/completions');
    expect(init.headers.Authorization).toBe('Bearer test-key');
    expect(JSON.parse(init.body)).toMatchObject({
      model: 'test-model',
      temperature: 0.3,
      messages: [{ role: 'user', content: 'Evidence' }],
    });
    expect(timeout).toHaveBeenCalledWith(1234);
  });

  it('rejects empty model responses', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ choices: [] })));
    await expect(new OpenAICompatibleProvider(options).analyze('Evidence', 0.7)).rejects.toThrow(
      'No text content',
    );
  });

  it('reports authentication failure without exposing the response body', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('secret detail', { status: 401 })),
    );
    const health = await new OpenAICompatibleProvider(options).healthCheck();
    expect(health).toMatchObject({ status: 'error', message: 'HTTP 401' });
    expect(await new OpenAICompatibleProvider(options).available()).toBe(false);
  });

  it('reports connection failures', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('connection refused')));
    expect(await new OpenAICompatibleProvider(options).healthCheck()).toMatchObject({
      status: 'error',
      message: 'OpenAI-compatible connection failed',
    });
  });

  it('does not expose network error details in health responses', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('test-secret-123')));
    const health = await new OpenAICompatibleProvider(options).healthCheck();
    expect(health.status).toBe('error');
    expect(health.message).not.toContain('test-secret-123');
  });

  it.each([
    { baseUrl: 'https://user:secret@gateway.example/v1' },
    { baseUrl: 'https://gateway.example/v1?token=secret' },
    { baseUrl: 'https://gateway.example/v1?' },
    { baseUrl: 'https://gateway.example/v1#fragment' },
    { baseUrl: 'https://gateway.example/v1#' },
    { baseUrl: 'not a URL' },
    { apiKey: '  ' },
    { model: '  ' },
    { timeoutMs: 0 },
  ])('rejects invalid provider options', (override) => {
    expect(() => new OpenAICompatibleProvider({ ...options, ...override })).toThrow();
  });

  it.each([401, 403, 400])('does not expose HTTP %i response bodies or retry', async (status) => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('test-secret-123', { status }));
    vi.stubGlobal('fetch', fetchMock);
    let message = '';
    try {
      await new OpenAICompatibleProvider(options).analyze('Evidence', 0.7);
    } catch (error) {
      message = String(error);
    }
    expect(message).toContain(`HTTP ${status}`);
    expect(message).not.toContain('test-secret-123');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([429, 500, 503])('retries HTTP %i once', async (status) => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('unavailable', { status }))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: 'Recovered' } }] }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(new OpenAICompatibleProvider(options).analyze('Evidence', 0.7))
      .resolves.toBe('Recovered');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('retries network failures once without exposing the error detail', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('test-secret-123'));
    vi.stubGlobal('fetch', fetchMock);
    await expect(new OpenAICompatibleProvider(options).analyze('Evidence', 0.7))
      .rejects.not.toThrow('test-secret-123');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('retries when the response body times out', async () => {
    const first = new Response('{}', { status: 200 });
    vi.spyOn(first, 'json').mockRejectedValue(new DOMException('Timed out', 'TimeoutError'));
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: 'Recovered' } }] }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(new OpenAICompatibleProvider(options).analyze('Evidence', 0.7))
      .resolves.toBe('Recovered');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    'null',
    '{"choices":{}}',
    '{"error":{"message":"test-secret-123"}}',
    '{invalid json',
  ])('rejects malformed or invalid completion safely without retry', async (body) => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(body, {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);
    let message = '';
    try {
      await new OpenAICompatibleProvider(options).analyze('Evidence', 0.7);
    } catch (error) {
      message = String(error);
    }
    expect(message).toMatch(/response/i);
    expect(message).not.toContain('test-secret-123');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('provider request configuration', () => {
  it('passes the configured Gemini model and timeout', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        Response.json({ candidates: [{ content: { parts: [{ text: 'Report' }] } }] }),
      );
    vi.stubGlobal('fetch', fetchMock);
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    await new GeminiProvider('key', 'configured-model', 2345).analyze('Evidence', 0.2);
    expect(fetchMock.mock.calls[0]![0]).toContain('/configured-model:generateContent');
    expect(timeout).toHaveBeenCalledWith(2345);
  });

  it('passes Ollama temperature in options and applies the configured timeout', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ response: 'Report' }));
    vi.stubGlobal('fetch', fetchMock);
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    await new OllamaProvider('http://localhost:11434/', 'configured-model', 3456).analyze(
      'Evidence',
      0.2,
    );
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('http://localhost:11434/api/generate');
    expect(JSON.parse(init.body)).toMatchObject({
      model: 'configured-model',
      options: { temperature: 0.2 },
      stream: false,
    });
    expect(timeout).toHaveBeenCalledWith(3456);
  });
});
