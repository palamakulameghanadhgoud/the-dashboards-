import { z } from 'zod';

const optionalString = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() !== '' ? v.trim() : undefined));

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    APP_TIMEZONE: z.string().default('Asia/Kolkata'),

    DATABASE_URL: z.string().url(),
    REDIS_URL: z.string().url(),

    TELEGRAM_BOT_TOKEN: z.string().regex(/^\d+:[\w-]{30,}$/, 'TELEGRAM_BOT_TOKEN looks invalid'),
    TELEGRAM_MODE: z.enum(['polling', 'webhook']).default('polling'),
    PUBLIC_BASE_URL: optionalString.pipe(z.string().url().optional()),
    TELEGRAM_WEBHOOK_SECRET: optionalString.pipe(
      z
        .string()
        .regex(/^[A-Za-z0-9_-]{16,256}$/, 'must be 16-256 chars of A-Z a-z 0-9 _ -')
        .optional(),
    ),

    ANTHROPIC_API_KEY: optionalString,
    LLM_MODEL: z.string().default('claude-haiku-5-5'),
    LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(20_000),

    GROQ_API_KEY: optionalString,
    GROQ_BASE_URL: z.string().url().default('https://api.groq.com/openai/v1'),
    STT_MODEL: z.string().default('whisper-large-v3-turbo'),

    DASHBOARD_URL: optionalString.pipe(z.string().url().optional()),
    INTAKE_WORKER_INLINE: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),

    JOBS_INLINE: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),

    MEDIA_DIR: z.string().default('data/media'),
    MINUTES_TIMEOUT_MS: z.coerce.number().int().positive().default(180_000),

    DEFAULT_DUE_HOUR: z.coerce.number().int().min(0).max(23).default(17),
  })
  .superRefine((env, ctx) => {
    if (env.TELEGRAM_MODE === 'webhook') {
      if (!env.PUBLIC_BASE_URL?.startsWith('https://')) {
        ctx.addIssue({
          code: 'custom',
          path: ['PUBLIC_BASE_URL'],
          message: 'https URL required in webhook mode',
        });
      }
      if (!env.TELEGRAM_WEBHOOK_SECRET) {
        ctx.addIssue({
          code: 'custom',
          path: ['TELEGRAM_WEBHOOK_SECRET'],
          message: 'required in webhook mode',
        });
      }
    }
  });

export type Env = z.infer<typeof envSchema>;

export function dashboardBaseUrl(env: Env): string {
  return (env.DASHBOARD_URL ?? env.PUBLIC_BASE_URL ?? `http://localhost:${env.PORT}`).replace(/\/+$/, '');
}

let cached: Env | undefined;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  if (cached) return cached;
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  cached = parsed.data;
  return cached;
}
