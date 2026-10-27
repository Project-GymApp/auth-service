import { z } from 'zod';

/**
 * Every operational bound is configuration, not code (FR-008, FR-010, FR-015,
 * FR-020). Defaults are the numbers plan.md *Numbers the specification left
 * to planning* chose; nothing in the design depends on their magnitude.
 *
 * The service refuses to start on any missing or malformed value. It never
 * guesses a key, a credential or a URL.
 */
const port = z.coerce.number().int().min(1).max(65535);
const positiveInt = z.coerce.number().int().min(1);

export const configSchema = z
  .object({
    // --- Database: the app connects as auth_app; migrations run as auth_owner.
    DATABASE_URL: z.string().url(),
    MIGRATION_DATABASE_URL: z.string().url(),

    BROKER_URL: z.string().min(1),

    PEOPLE_BASE_URL: z.string().url(),
    ORGANIZATION_BASE_URL: z.string().url(),
    DEPENDENCY_TIMEOUT_MS: positiveInt.default(2000),

    // --- Keys and credentials. Never logged, never echoed in an error.
    AUTH_SIGNING_KEYS_DIR: z.string().min(1),
    AUTH_SIGNING_KID: z.string().regex(/^[A-Za-z0-9._-]+$/, 'letters, digits, dot, dash, underscore'),
    AUTH_OUTBOX_KEY: z
      .string()
      .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64'),
    // Long enough that guessing it is not the weak point (002 R-005).
    AUTH_OPERATOR_CREDENTIAL: z.string().min(32),

    // --- Lockout (FR-008, research R-006)
    LOCKOUT_THRESHOLD: positiveInt.default(5),
    LOCKOUT_MINUTES: positiveInt.default(15),

    // --- Secret-setting capabilities and recovery (FR-010, FR-015, research R-008)
    ACTIVATION_TTL_HOURS: positiveInt.default(72),
    RECOVERY_TTL_MINUTES: positiveInt.default(30),
    RECOVERY_PER_CREDENTIAL_PER_HOUR: positiveInt.default(3),
    RECOVERY_PER_ORIGIN_PER_HOUR: positiveInt.default(20),

    // --- Accepted secret (FR-020, research R-004)
    SECRET_MIN_LENGTH: positiveInt.default(12),
    SECRET_MAX_LENGTH: positiveInt.default(128),

    // --- Session lifetimes, fixed by 001 tokens.md (research R-007)
    ACCESS_TOKEN_TTL_SECONDS: positiveInt.default(600),
    REFRESH_TOKEN_TTL_HOURS: positiveInt.default(12),

    // --- Delivery requests (research R-009)
    DELIVERY_CEILING_HOURS: positiveInt.default(24),
    RELAY_INTERVAL_MS: positiveInt.default(1000),

    // --- Ports (research R-014)
    APP_PORT: port.default(8083),
    OPERATOR_PORT: port.default(9083),
    MANAGEMENT_PORT: port.default(8183),
  })
  .superRefine((cfg, ctx) => {
    if (cfg.SECRET_MIN_LENGTH > cfg.SECRET_MAX_LENGTH) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['SECRET_MIN_LENGTH'],
        message: 'must not exceed SECRET_MAX_LENGTH',
      });
    }
    const ports = [cfg.APP_PORT, cfg.OPERATOR_PORT, cfg.MANAGEMENT_PORT];
    if (new Set(ports).size !== ports.length) {
      // The operator surface must never share a listener with the tenant API (R-014).
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['OPERATOR_PORT'], message: 'ports must differ' });
    }
  });

export type AppConfig = z.infer<typeof configSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = configSchema.safeParse(env);
  if (!parsed.success) {
    // Which variables are wrong, never their values - a key or credential
    // must not reach a crash log (Constitution IX).
    const fields = parsed.error.issues
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid configuration - ${fields}`);
  }
  return parsed.data;
}
