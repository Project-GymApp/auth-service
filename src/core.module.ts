import { type DynamicModule, type INestApplicationContext, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ClientsModule } from './clients/clients.module';
import { OrganizationClient } from './clients/organization.client';
import { PeopleClient } from './clients/people.client';
import { loadConfig } from './config/app-config';
import { CryptoModule } from './crypto/crypto.module';
import { OutboxCipher } from './crypto/outbox-cipher';
import { SessionTokens } from './crypto/session-token';
import { ServiceTokens } from './crypto/service-tokens';
import { SigningKeys } from './crypto/signing-keys';
import { DatabaseModule } from './database/database.module';
import { DeliveryOutbox } from './messaging/delivery-outbox';
import { MessagingModule } from './messaging/messaging.module';
import { Metrics } from './observability/metrics';
import { ObservabilityModule } from './observability/observability.module';

/**
 * Everything the three listeners share, built once (research R-014).
 *
 * Nest gives each HTTP application its own container, and this service runs
 * three - one per port, so the operator surface is never mounted where the
 * tenant API is. The core is a standalone application context: configuration,
 * the pool, keys, clients, the broker, the relay and the metrics registry
 * exist exactly once, and their lifecycle hooks run once.
 *
 * Configuration is validated from `env` alone and never written back into
 * process.env, so a test can run several services with different settings.
 */
@Module({})
export class CoreModule {
  static forRoot(env: NodeJS.ProcessEnv = process.env): DynamicModule {
    return {
      module: CoreModule,
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, skipProcessEnv: true, load: [() => ({ ...loadConfig(env) })] }),
        DatabaseModule,
        ObservabilityModule,
        CryptoModule,
        ClientsModule,
        MessagingModule,
      ],
    };
  }
}

/** What feature modules may inject from the core. */
const SHARED = [ConfigService, Metrics, SigningKeys, SessionTokens, ServiceTokens, OutboxCipher, PeopleClient, OrganizationClient, DeliveryOutbox];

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
