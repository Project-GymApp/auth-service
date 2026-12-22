import { applyDecorators } from '@nestjs/common';
import { Type, plainToInstance } from 'class-transformer';
import { IsInt, IsOptional, IsString, Matches, Max, Min, MinLength, ValidateBy, validateSync } from 'class-validator';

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
  @IsUrl() DATABASE_URL!: string;
  @IsUrl() MIGRATION_DATABASE_URL!: string;

  @IsString() @MinLength(1) BROKER_URL!: string;

  @IsUrl() PEOPLE_BASE_URL!: string;
  @IsUrl() ORGANIZATION_BASE_URL!: string;
  @PositiveInt() DEPENDENCY_TIMEOUT_MS = 2000;

  @IsString() @MinLength(1) AUTH_SIGNING_KEYS_DIR!: string;
  @IsString() @Matches(/^[A-Za-z0-9._-]+$/) AUTH_SIGNING_KID!: string;
  @Is32ByteBase64() AUTH_OUTBOX_KEY!: string;
  @Is32ByteBase64() AUTH_OPERATOR_TOTP_KEY!: string;
  @IsString() @MinLength(32) AUTH_OPERATOR_CREDENTIAL!: string;

  @IsOptional() @IsString() AUTH_SERVICE_CLIENTS_DIR?: string;
  @IsUrl() AUTH_TOKEN_ENDPOINT_URL!: string;

  @PositiveInt() LOCKOUT_THRESHOLD = 5;
  @PositiveInt() LOCKOUT_MINUTES = 15;

  @PositiveInt() ACTIVATION_TTL_HOURS = 72;
  @PositiveInt() RECOVERY_TTL_MINUTES = 30;
  @PositiveInt() RECOVERY_PER_CREDENTIAL_PER_HOUR = 3;
  @PositiveInt() RECOVERY_PER_ORIGIN_PER_HOUR = 20;
  @PositiveInt() EMAIL_CHANGE_TTL_HOURS = 24;

  @PositiveInt() SECRET_MIN_LENGTH = 12;
  @PositiveInt() SECRET_MAX_LENGTH = 128;

  @PositiveInt() ACCESS_TOKEN_TTL_SECONDS = 600;
  @PositiveInt() REFRESH_TOKEN_TTL_HOURS = 12;
  @PositiveInt() CLIENT_REFRESH_TOKEN_TTL_DAYS = 30;

  @PositiveInt() DELIVERY_CEILING_HOURS = 24;
  @PositiveInt() RELAY_INTERVAL_MS = 1000;

  @IsString() @MinLength(1) TRUSTED_PROXIES = 'loopback';

  @Port() APP_PORT = 8083;
  @Port() OPERATOR_PORT = 9083;
  @Port() MANAGEMENT_PORT = 8183;
}

const KEYS = new Set(Object.keys(new AppConfig()));

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const declared = Object.fromEntries(Object.entries(env).filter(([k]) => KEYS.has(k)));
  const config = plainToInstance(AppConfig, declared, { exposeDefaultValues: true });
  const issues = validateSync(config).map((e) => `${e.property}: ${Object.keys(e.constraints ?? {}).join(', ')}`);

  if (config.SECRET_MIN_LENGTH > config.SECRET_MAX_LENGTH) issues.push('SECRET_MIN_LENGTH: must not exceed SECRET_MAX_LENGTH');
  const ports = [config.APP_PORT, config.OPERATOR_PORT, config.MANAGEMENT_PORT];
  if (new Set(ports).size !== ports.length) issues.push('OPERATOR_PORT: ports must differ');

  if (issues.length) throw new Error(`Invalid configuration - ${issues.join('; ')}`);
  return config;
}
