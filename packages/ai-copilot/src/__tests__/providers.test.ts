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
      message: 'connection refused',
    });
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
