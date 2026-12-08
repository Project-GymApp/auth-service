import { type DynamicModule, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ClientsModule } from './clients/clients.module';
import { loadConfig } from './config/app-config';
import { CryptoModule } from './crypto/crypto.module';
import { DatabaseModule } from './database/database.module';
import { MessagingModule } from './messaging/messaging.module';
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
