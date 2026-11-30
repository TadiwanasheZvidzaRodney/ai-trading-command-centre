import type { HealthCheckResult } from '../types.js';
import { BaseAIProvider } from './base.js';

export interface OpenAICompatibleOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs?: number;
}

class OpenAIRequestError extends Error {
  constructor(message: string, readonly retryable = false) {
    super(message);
  }
}

/**
 * Minimal OpenAI-compatible chat-completions provider.
 *
 * Works with OpenAI and local gateways that expose the same
 * `POST {baseUrl}/chat/completions` contract (for example LM Studio, vLLM or
 * OpenRouter). The base URL should include the API version segment, e.g.
 * `https://api.openai.com/v1`.
 */
export class OpenAICompatibleProvider extends BaseAIProvider {
  name = 'openai-compatible';
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly model: string;
  readonly modelVersion: string;
  private readonly timeoutMs: number;

  constructor(options: OpenAICompatibleOptions) {
    super();
    let url: URL;
    try {
      url = new URL(options.baseUrl);
    } catch {
      throw new Error('OpenAI-compatible provider requires a valid HTTP(S) base URL');
    }
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') ||
        url.username || url.password || url.href.includes('?') || url.href.includes('#')) {
      throw new Error('OpenAI-compatible provider requires a safe HTTP(S) base URL');
    }
    if (!options.apiKey.trim() || !options.model.trim()) {
      throw new Error('OpenAI-compatible provider requires an API key and model');
    }
    if (options.timeoutMs !== undefined &&
        (!Number.isInteger(options.timeoutMs) || options.timeoutMs < 1 || options.timeoutMs > 300_000)) {
      throw new Error('OpenAI-compatible provider requires a valid timeout');
    }
    this.baseUrl = url.toString().replace(/\/+$/, '');
    this.apiKey = options.apiKey.trim();
    this.model = options.model.trim();
    this.modelVersion = this.model;
    this.timeoutMs = options.timeoutMs ?? 60_000;
  }

  async available(): Promise<boolean> {
    try {
      const { status } = await this.healthCheck();
      return status === 'ok';
    } catch (error) {
      this.log.debug({ error }, 'OpenAI-compatible provider not available');
      return false;
    }
  }

  async analyze(prompt: string, temperature: number): Promise<string> {
    return this.retry(async () => {
      const started = Date.now();
      let response: Response;
      try {
        response = await fetch(`${this.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.apiKey}`,
          },
          body: JSON.stringify({
            model: this.model,
            temperature,
            max_tokens: 2000,
            messages: [{ role: 'user', content: prompt }],
          }),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch {
        throw new OpenAIRequestError('OpenAI-compatible connection failed', true);
      }

      if (!response.ok) {
        throw new OpenAIRequestError(
          `OpenAI-compatible HTTP ${response.status}`,
          response.status === 429 || (response.status >= 500 && response.status <= 599),
        );
      }

      let data: unknown;
      try {
        data = await response.json();
      } catch (error) {
        if (error instanceof Error &&
            (error.name === 'TimeoutError' || error.name === 'AbortError' || error instanceof TypeError)) {
          throw new OpenAIRequestError('OpenAI-compatible connection failed', true);
        }
        throw new OpenAIRequestError('Invalid OpenAI-compatible response');
      }

      const choices = typeof data === 'object' && data !== null && 'choices' in data
        ? data.choices : undefined;
      const first = Array.isArray(choices) ? choices[0] : undefined;
      const message: unknown = typeof first === 'object' && first !== null && 'message' in first
        ? first.message : undefined;
      const text = typeof message === 'object' && message !== null && 'content' in message
        ? message.content : undefined;
      if (typeof text !== 'string' || text.trim().length === 0) {
        throw new OpenAIRequestError('No text content in OpenAI-compatible response');
      }

      this.log.info({ latency: Date.now() - started, model: this.model }, 'Analysis completed');
      return text;
    }, 2, 1000, (error) => error instanceof OpenAIRequestError && error.retryable);
  }

  async healthCheck(): Promise<HealthCheckResult> {
    const started = Date.now();
    try {
      const response = await fetch(`${this.baseUrl}/models`, {
        headers: { Authorization: `Bearer ${this.apiKey}` },
        signal: AbortSignal.timeout(Math.min(this.timeoutMs, 10_000)),
      });
      const latency = Date.now() - started;
      if (!response.ok) {
        return {
          status: 'error',
          latencyMs: latency,
          message: `HTTP ${response.status}`,
        };
      }
      return {
        status: 'ok',
        latencyMs: latency,
        message: 'OpenAI-compatible endpoint responsive',
      };
    } catch {
      return {
        status: 'error',
        latencyMs: Date.now() - started,
        message: 'OpenAI-compatible connection failed',
      };
    }
  }
}
