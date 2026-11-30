import type { HealthCheckResult } from '../types.js';
import { BaseAIProvider } from './base.js';

export interface OpenAICompatibleOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs?: number;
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
  private readonly timeoutMs: number;

  constructor(options: OpenAICompatibleOptions) {
    super();
    if (!options.baseUrl || !options.apiKey) {
      throw new Error('OpenAI-compatible provider requires a base URL and API key');
    }
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.apiKey = options.apiKey;
    this.model = options.model;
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
      const response = await fetch(`${this.baseUrl}/chat/completions`, {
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

      if (!response.ok) {
        const error = await response.text();
        throw new Error(`HTTP ${response.status}: ${error.slice(0, 500)}`);
      }

      const data = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        error?: { message?: string };
      };

      if (data.error) {
        throw new Error(`OpenAI-compatible API error: ${data.error.message}`);
      }

      const text = data.choices?.[0]?.message?.content;
      if (typeof text !== 'string' || text.trim().length === 0) {
        throw new Error('No text content in OpenAI-compatible response');
      }

      this.log.info({ latency: Date.now() - started, model: this.model }, 'Analysis completed');
      return text;
    });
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
    } catch (error) {
      return {
        status: 'error',
        latencyMs: Date.now() - started,
        message: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }
}
