import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/app-config';
import { ClientRegistry } from './client-registry.service';
import { TokenController } from './token.controller';
import { TokenService } from './token.service';

/** Service credentials for the platform's internal calls (001 C21, spec FR-103). On 8083, beside the JWKS. */
@Module({
  controllers: [TokenController],
  providers: [
    TokenService,
    {
      provide: ClientRegistry,
      useFactory: (c: ConfigService<AppConfig, true>) => ClientRegistry.load(c.get('AUTH_SERVICE_CLIENTS_DIR', { infer: true })),
      inject: [ConfigService],
    },
  ],
})
export class ServiceCredentialsModule {}
