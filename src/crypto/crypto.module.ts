import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/app-config';
import { OperatorTokens } from './operator-token.service';
import { OutboxCipher } from './outbox-cipher.service';
import { PasswordService } from './password.service';
import { OutboundCredentials } from './outbound-credentials.service';
import { ServiceTokens } from './service-tokens.service';
import { SessionTokens } from './session-token.service';
import { SigningKeys } from './signing-keys.service';
import { Totp } from './totp.service';

/**
 * Keys load at construction, so a missing or undersized signing key or a
 * malformed outbox key fails startup before any port opens.
 */
type Config = ConfigService<AppConfig, true>;

@Module({
  providers: [
    PasswordService,
    {
      provide: SigningKeys,
      useFactory: (c: Config) => SigningKeys.load(c.get('AUTH_SIGNING_KEYS_DIR', { infer: true }), c.get('AUTH_SIGNING_KID', { infer: true })),
      inject: [ConfigService],
    },
    {
      provide: SessionTokens,
      useFactory: (keys: SigningKeys, c: Config) => new SessionTokens(keys, c.get('ACCESS_TOKEN_TTL_SECONDS', { infer: true })),
      inject: [SigningKeys, ConfigService],
    },
    {
      provide: OutboxCipher,
      useFactory: (c: Config) => new OutboxCipher(c.get('AUTH_OUTBOX_KEY', { infer: true })),
      inject: [ConfigService],
    },
    { provide: Totp, useFactory: (c: Config) => new Totp(c.get('AUTH_OPERATOR_TOTP_KEY', { infer: true })), inject: [ConfigService] },
    { provide: ServiceTokens, useFactory: (keys: SigningKeys) => new ServiceTokens(keys), inject: [SigningKeys] },
    { provide: OperatorTokens, useFactory: (keys: SigningKeys) => new OperatorTokens(keys), inject: [SigningKeys] },
    { provide: OutboundCredentials, useFactory: (tokens: ServiceTokens) => new OutboundCredentials(tokens), inject: [ServiceTokens] },
  ],
  exports: [PasswordService, SigningKeys, SessionTokens, OutboxCipher, Totp, ServiceTokens, OperatorTokens, OutboundCredentials],
})
export class CryptoModule {}
