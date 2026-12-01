import { applyDecorators } from '@nestjs/common';
import { Type, plainToInstance } from 'class-transformer';
import { IsInt, IsOptional, IsString, Matches, Max, Min, MinLength, ValidateBy, validateSync } from 'class-validator';

/**
 * Every operational bound is configuration, not code (FR-008, FR-010, FR-015,
 * FR-020). Defaults are the numbers plan.md *Numbers the specification left
 * to planning* chose; nothing in the design depends on their magnitude.
 *
 * The service refuses to start on any missing or malformed value. It never
 * guesses a key, a credential or a URL.
 */
const IsUrl = () =>
  ValidateBy({ name: 'isUrl', validator: { validate: (v) => typeof v === 'string' && URL.canParse(v) } });

const Is32ByteBase64 = () =>
  ValidateBy({
    name: 'is32ByteBase64',
    validator: { validate: (v) => typeof v === 'string' && Buffer.from(v, 'base64').length === 32 },
  });

const PositiveInt = () => applyDecorators(Type(() => Number), IsInt(), Min(1));
const Port = () => applyDecorators(PositiveInt(), Max(65535));

export class AppConfig {
  // --- Database: the app connects as auth_app; migrations run as auth_owner.
  @IsUrl() DATABASE_URL!: string;
  @IsUrl() MIGRATION_DATABASE_URL!: string;

  @IsString() @MinLength(1) BROKER_URL!: string;

  @IsUrl() PEOPLE_BASE_URL!: string;
  @IsUrl() ORGANIZATION_BASE_URL!: string;
  @PositiveInt() DEPENDENCY_TIMEOUT_MS = 2000;

  // --- Keys and credentials. Never logged, never echoed in an error.
  @IsString() @MinLength(1) AUTH_SIGNING_KEYS_DIR!: string;
  @IsString() @Matches(/^[A-Za-z0-9._-]+$/) AUTH_SIGNING_KID!: string;
  @Is32ByteBase64() AUTH_OUTBOX_KEY!: string;
  // Long enough that guessing it is not the weak point (002 R-005).
  @IsString() @MinLength(32) AUTH_OPERATOR_CREDENTIAL!: string;

  // --- Service credentials (001 C21, FR-103). Callers' PUBLIC keys, <client-id>.<kid>.pem;
  // absent or empty registers nobody. The URL is the `aud` every client assertion must carry.
  @IsOptional() @IsString() AUTH_SERVICE_CLIENTS_DIR?: string;
  @IsUrl() AUTH_TOKEN_ENDPOINT_URL!: string;

  // --- Lockout (FR-008, research R-006)
  @PositiveInt() LOCKOUT_THRESHOLD = 5;
  @PositiveInt() LOCKOUT_MINUTES = 15;

  // --- Secret-setting capabilities and recovery (FR-010, FR-015, research R-008)
  @PositiveInt() ACTIVATION_TTL_HOURS = 72;
  @PositiveInt() RECOVERY_TTL_MINUTES = 30;
  @PositiveInt() RECOVERY_PER_CREDENTIAL_PER_HOUR = 3;
  @PositiveInt() RECOVERY_PER_ORIGIN_PER_HOUR = 20;

  // --- Accepted secret (FR-020, research R-004)
  @PositiveInt() SECRET_MIN_LENGTH = 12;
  @PositiveInt() SECRET_MAX_LENGTH = 128;

  // --- Session lifetimes, fixed by 001 tokens.md (research R-007)
  @PositiveInt() ACCESS_TOKEN_TTL_SECONDS = 600;
  @PositiveInt() REFRESH_TOKEN_TTL_HOURS = 12;

  // --- Delivery requests (research R-009)
  @PositiveInt() DELIVERY_CEILING_HOURS = 24;
  @PositiveInt() RELAY_INTERVAL_MS = 1000;

  // --- Ports (research R-014)
  @Port() APP_PORT = 8083;
  @Port() OPERATOR_PORT = 9083;
  @Port() MANAGEMENT_PORT = 8183;
}

// Class fields use define semantics (ES2022+), so every declared variable is an own key.
const KEYS = new Set(Object.keys(new AppConfig()));

/** Validates `env` into an AppConfig, or throws naming the variables at fault - never their values. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  // Only the declared variables, so nothing else from the environment rides along.
  const declared = Object.fromEntries(Object.entries(env).filter(([k]) => KEYS.has(k)));
  const config = plainToInstance(AppConfig, declared, { exposeDefaultValues: true });
  const issues = validateSync(config).map((e) => `${e.property}: ${Object.keys(e.constraints ?? {}).join(', ')}`);

  if (config.SECRET_MIN_LENGTH > config.SECRET_MAX_LENGTH) issues.push('SECRET_MIN_LENGTH: must not exceed SECRET_MAX_LENGTH');
  const ports = [config.APP_PORT, config.OPERATOR_PORT, config.MANAGEMENT_PORT];
  // The operator surface must never share a listener with the tenant API (R-014).
  if (new Set(ports).size !== ports.length) issues.push('OPERATOR_PORT: ports must differ');

  // Which variables are wrong, never their values - a key or credential
  // must not reach a crash log (Constitution IX).
  if (issues.length) throw new Error(`Invalid configuration - ${issues.join('; ')}`);
  return config;
}
