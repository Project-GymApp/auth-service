import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/app-config';
import { CryptoModule } from '../crypto/crypto.module';
import { OutboundCredentials } from '../crypto/outbound-credentials.service';
import { HttpClient } from './http';
import { OrganizationClient } from './organization.client';
import { PeopleClient } from './people.client';

type Config = ConfigService<AppConfig, true>;

/**
 * One HttpClient per consumed provider, each with the same fixed timeout
 * (research R-016), and each presenting a service token for that provider
 * (001 C21, FR-105).
 */
@Module({
  imports: [CryptoModule],
  providers: [
    {
      provide: PeopleClient,
      useFactory: (c: Config, creds: OutboundCredentials) =>
        new PeopleClient(
          new HttpClient('people', c.get('PEOPLE_BASE_URL', { infer: true }), c.get('DEPENDENCY_TIMEOUT_MS', { infer: true }), () =>
            creds.bearer('people'),
          ),
        ),
      inject: [ConfigService, OutboundCredentials],
    },
    {
      provide: OrganizationClient,
      useFactory: (c: Config, creds: OutboundCredentials) =>
        new OrganizationClient(
          new HttpClient(
            'organization',
            c.get('ORGANIZATION_BASE_URL', { infer: true }),
            c.get('DEPENDENCY_TIMEOUT_MS', { infer: true }),
            () => creds.bearer('organization'),
          ),
        ),
      inject: [ConfigService, OutboundCredentials],
    },
  ],
  exports: [PeopleClient, OrganizationClient],
})
export class ClientsModule {}
