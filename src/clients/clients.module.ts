import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/app-config';
import { HttpClient } from './http';
import { OrganizationClient } from './organization.client';
import { PeopleClient } from './people.client';

type Config = ConfigService<AppConfig, true>;

/** One HttpClient per consumed provider, each with the same fixed timeout (research R-016). */
@Module({
  providers: [
    {
      provide: PeopleClient,
      useFactory: (c: Config) =>
        new PeopleClient(new HttpClient('people', c.get('PEOPLE_BASE_URL', { infer: true }), c.get('DEPENDENCY_TIMEOUT_MS', { infer: true }))),
      inject: [ConfigService],
    },
    {
      provide: OrganizationClient,
      useFactory: (c: Config) =>
        new OrganizationClient(
          new HttpClient('organization', c.get('ORGANIZATION_BASE_URL', { infer: true }), c.get('DEPENDENCY_TIMEOUT_MS', { infer: true })),
        ),
      inject: [ConfigService],
    },
  ],
  exports: [PeopleClient, OrganizationClient],
})
export class ClientsModule {}
