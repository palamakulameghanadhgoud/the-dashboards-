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

    GOOGLE_CLIENT_ID: optionalString,
    GOOGLE_CLIENT_SECRET: optionalString,
    ALLOWED_EMAIL_DOMAINS: z
      .string()
      .default('klh.edu.in,kluniversity.in')
      .transform((v) =>
        v
          .split(',')
          .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
          .filter(Boolean),
      ),

    SMTP_HOST: optionalString,
    SMTP_PORT: z.coerce.number().int().positive().default(587),
    SMTP_SECURE: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    SMTP_USER: optionalString,
    SMTP_PASS: optionalString,
    MAIL_FROM: optionalString,

    TELEGRAM_BOT_USERNAME: optionalString,

    CALL_PROVIDER: z.enum(['test', 'vobiz', 'plivo']).default('test'),
    VOBIZ_AUTH_ID: optionalString,
    VOBIZ_AUTH_TOKEN: optionalString,
    VOBIZ_FROM_NUMBER: optionalString,
    PLIVO_AUTH_ID: optionalString,
    PLIVO_AUTH_TOKEN: optionalString,
    PLIVO_FROM_NUMBER: optionalString,
    CALLS_PER_SECOND: z.coerce.number().positive().max(10).default(1),
    CALLS_DAILY_LIMIT: z.coerce.number().int().positive().default(300),

    AGENT_FOLLOWUPS: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    AGENT_CALL_AFTER_DAYS: z.coerce.number().int().min(0).default(0),
  })
  .superRefine((env, ctx) => {
    if (env.CALL_PROVIDER !== 'test') {
      const keys =
        env.CALL_PROVIDER === 'vobiz'
          ? (['VOBIZ_AUTH_ID', 'VOBIZ_AUTH_TOKEN', 'VOBIZ_FROM_NUMBER'] as const)
          : (['PLIVO_AUTH_ID', 'PLIVO_AUTH_TOKEN', 'PLIVO_FROM_NUMBER'] as const);
      for (const key of keys) {
        if (!env[key]) ctx.addIssue({ code: 'custom', path: [key], message: `required when CALL_PROVIDER=${env.CALL_PROVIDER}` });
      }
      if (!env.PUBLIC_BASE_URL?.startsWith('https://')) {
        ctx.addIssue({
          code: 'custom',
          path: ['PUBLIC_BASE_URL'],
          message: 'a public https URL is required for real calls (the provider fetches the call script from it)',
        });
      }
    }
    if (Boolean(env.GOOGLE_CLIENT_ID) !== Boolean(env.GOOGLE_CLIENT_SECRET)) {
      ctx.addIssue({ code: 'custom', path: ['GOOGLE_CLIENT_SECRET'], message: 'set both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET' });
    }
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
