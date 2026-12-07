import Anthropic from '@anthropic-ai/sdk';
import type { Logger } from '../utils/logger.js';

export type JsonSchema = Record<string, unknown>;

export interface LlmJsonRequest {
  system: string;
  user: string;
  schema: JsonSchema;
  maxTokens?: number;
}

export interface LlmClient {
  completeJson(request: LlmJsonRequest): Promise<unknown>;
}

export class LlmError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'LlmError';
  }
}

export interface LlmConfig {
  apiKey: string | undefined;
  model: string;
  timeoutMs: number;
}

export function createLlmClient(config: LlmConfig, logger: Logger): LlmClient {
  const client = new Anthropic({
    ...(config.apiKey ? { apiKey: config.apiKey } : {}),
    timeout: config.timeoutMs,
    maxRetries: 2,
  });

  return {
    async completeJson({ system, user, schema, maxTokens = 4000 }) {
      const started = Date.now();
      let response: Anthropic.Message;
      try {
        response = await client.messages.create({
          model: config.model,
          max_tokens: maxTokens,
          system,
          messages: [{ role: 'user', content: user }],
          output_config: { effort: 'low', format: { type: 'json_schema', schema } },
        });
      } catch (err) {
        if (err instanceof Anthropic.AuthenticationError) {
          logger.error('Anthropic authentication failed: check ANTHROPIC_API_KEY');
        } else if (err instanceof Anthropic.RateLimitError) {
          logger.warn('Anthropic rate limit hit');
        }
        throw new LlmError('LLM request failed', { cause: err });
      }

      logger.debug(
        { ms: Date.now() - started, usage: response.usage, stop: response.stop_reason },
        'llm call',
      );
      if (response.stop_reason === 'refusal') {
        throw new LlmError(`LLM refused (${response.stop_details?.category ?? 'unknown'})`);
      }
      if (response.stop_reason === 'max_tokens') throw new LlmError('LLM output truncated');

      const text = response.content
        .filter((b): b is Anthropic.TextBlock => b.type === 'text')
        .map((b) => b.text)
        .join('');
      if (!text) throw new LlmError('LLM returned empty content');
      try {
        return JSON.parse(text) as unknown;
      } catch (err) {
        throw new LlmError('LLM returned invalid JSON', { cause: err });
      }
    },
  };
}
