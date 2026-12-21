import { applyDecorators } from '@nestjs/common';
import { Type, plainToInstance } from 'class-transformer';
import { IsInt, IsOptional, IsString, Matches, Max, Min, MinLength, ValidateBy, validateSync } from 'class-validator';

/**
 * Every operational bound is configuration, not code. Nothing in the design
 * depends on the defaults' magnitude.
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
  // Seals the keys of the operators' phones. Losing it unlinks every phone (015 R-1105).
  @Is32ByteBase64() AUTH_OPERATOR_TOTP_KEY!: string;
  // Long enough that guessing it is not the weak point.
  @IsString() @MinLength(32) AUTH_OPERATOR_CREDENTIAL!: string;

  // --- Service credentials. Callers' PUBLIC keys, <client-id>.<kid>.pem;
  // absent or empty registers nobody. The URL is the `aud` every client assertion must carry.
  @IsOptional() @IsString() AUTH_SERVICE_CLIENTS_DIR?: string;
  @IsUrl() AUTH_TOKEN_ENDPOINT_URL!: string;

  // --- Lockout
  @PositiveInt() LOCKOUT_THRESHOLD = 5;
  @PositiveInt() LOCKOUT_MINUTES = 15;

  // --- Secret-setting capabilities and recovery
  @PositiveInt() ACTIVATION_TTL_HOURS = 72;
  @PositiveInt() RECOVERY_TTL_MINUTES = 30;
  @PositiveInt() RECOVERY_PER_CREDENTIAL_PER_HOUR = 3;
  @PositiveInt() RECOVERY_PER_ORIGIN_PER_HOUR = 20;
  @PositiveInt() EMAIL_CHANGE_TTL_HOURS = 24;

  // --- Accepted secret
  @PositiveInt() SECRET_MIN_LENGTH = 12;
  @PositiveInt() SECRET_MAX_LENGTH = 128;

  // --- Session lifetimes, fixed platform-wide
  @PositiveInt() ACCESS_TOKEN_TTL_SECONDS = 600;
  @PositiveInt() REFRESH_TOKEN_TTL_HOURS = 12;
  // A client's renewal window slides: each renewal starts a fresh one (013 R-906).
  @PositiveInt() CLIENT_REFRESH_TOKEN_TTL_DAYS = 30;

  // --- Delivery requests
  @PositiveInt() DELIVERY_CEILING_HOURS = 24;
  @PositiveInt() RELAY_INTERVAL_MS = 1000;

  // --- Whose X-Forwarded-For is believed: Express's `trust proxy`, a comma-separated list of addresses or ranges.
  @IsString() @MinLength(1) TRUSTED_PROXIES = 'loopback';

  // --- Ports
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
  // The operator surface must never share a listener with the tenant API.
  if (new Set(ports).size !== ports.length) issues.push('OPERATOR_PORT: ports must differ');

  // Which variables are wrong, never their values - a key or credential
  // must not reach a crash log.
  if (issues.length) throw new Error(`Invalid configuration - ${issues.join('; ')}`);
  return config;
}
