import { type DynamicModule, type INestApplicationContext, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OrganizationClient } from './clients/organization.client';
import { PeopleClient } from './clients/people.client';
import { OperatorTokens } from './crypto/operator-token.service';
import { OutboxCipher } from './crypto/outbox-cipher.service';
import { PasswordService } from './crypto/password.service';
import { ServiceTokens } from './crypto/service-tokens.service';
import { SessionTokens } from './crypto/session-token.service';
import { SigningKeys } from './crypto/signing-keys.service';
import { Totp } from './crypto/totp.service';
import { TenantTransaction } from './database/tenant-transaction.service';
import { DeliveryOutboxService } from './messaging/delivery-outbox.service';
import { OutboxService } from './messaging/outbox.service';
import { Metrics } from './observability/metrics';

/** What feature modules may inject from the core. */
const SHARED = [ConfigService, Metrics, SigningKeys, SessionTokens, ServiceTokens, OperatorTokens, Totp, OutboxCipher, PasswordService, PeopleClient, OrganizationClient, DeliveryOutboxService, OutboxService, TenantTransaction];

/**
 * The core's instances, handed to a listener's container as values. Global,
 * so feature modules inject them as if they had imported the core.
 */
@Module({})
export class SharedModule {
  static from(core: INestApplicationContext): DynamicModule {
    return {
      module: SharedModule,
      global: true,
      providers: SHARED.map((token) => ({ provide: token, useValue: core.get(token, { strict: false }) })),
      exports: SHARED,
    };
  }
}
