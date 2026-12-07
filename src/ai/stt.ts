import OpenAI, { toFile } from 'openai';

export interface SttClient {
  transcribe(audio: Buffer, filename: string): Promise<string>;
}

export interface SttConfig {
  apiKey: string | undefined;
  baseURL: string;
  model: string;
}

export function createSttClient(config: SttConfig): SttClient {
  const client = config.apiKey
    ? new OpenAI({ apiKey: config.apiKey, baseURL: config.baseURL, timeout: 120_000, maxRetries: 2 })
    : null;

  return {
    async transcribe(audio, filename) {
      if (!client) throw new Error('GROQ_API_KEY is not configured');
      const res = await client.audio.transcriptions.create({
        file: await toFile(audio, filename),
        model: config.model,
        language: 'en',
        response_format: 'json',
      });
      return res.text.trim();
    },
  };
}
