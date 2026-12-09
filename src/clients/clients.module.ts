import { HttpModule, HttpService } from '@nestjs/axios';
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
 * One HttpClient per consumed provider, over Nest's HttpService (011 R-711),
 * each with the same fixed timeout (research R-016), and each presenting a service token for that provider
 * (001 C21, FR-105).
 */
@Module({
  imports: [CryptoModule, HttpModule],
  providers: [
    {
      provide: PeopleClient,
      useFactory: (c: Config, creds: OutboundCredentials, http: HttpService) =>
        new PeopleClient(
          new HttpClient('people', http, c.get('PEOPLE_BASE_URL', { infer: true }), c.get('DEPENDENCY_TIMEOUT_MS', { infer: true }), () =>
            creds.bearer('people'),
          ),
        ),
      inject: [ConfigService, OutboundCredentials, HttpService],
    },
    {
      provide: OrganizationClient,
      useFactory: (c: Config, creds: OutboundCredentials, http: HttpService) =>
        new OrganizationClient(
          new HttpClient(
            'organization',
            http,
            c.get('ORGANIZATION_BASE_URL', { infer: true }),
            c.get('DEPENDENCY_TIMEOUT_MS', { infer: true }),
            () => creds.bearer('organization'),
          ),
        ),
      inject: [ConfigService, OutboundCredentials, HttpService],
    },
  ],
  exports: [PeopleClient, OrganizationClient],
})
export class ClientsModule {}
