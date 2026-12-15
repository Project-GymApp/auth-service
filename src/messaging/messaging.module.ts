import { Inject, Module, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/app-config';
import { ClientAccessService } from '../client-access/client-access.service';
import { OrganizationClient } from '../clients/organization.client';
import { PeopleClient } from '../clients/people.client';
import { ClientsModule } from '../clients/clients.module';
import { CryptoModule } from '../crypto/crypto.module';
import { DatabaseModule } from '../database/database.module';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { OutboxCipher } from '../crypto/outbox-cipher.service';
import { Metrics } from '../observability/metrics';
import { ObservabilityModule } from '../observability/observability.module';
import { Broker } from './broker.service';
import { DeliveryOutboxService } from './delivery-outbox.service';
import { OutboxService } from './outbox.service';
import { Relay } from './relay.service';
import { clientDeactivatedConsumer } from './consumers/client-deactivated.consumer';
import { enrollmentCompletedConsumer } from './consumers/enrollment-completed.consumer';
import { staffDeactivatedConsumer } from './consumers/staff-deactivated.consumer';
import { tenantReactivatedConsumer } from './consumers/tenant-reactivated.consumer';
import { tenantSuspendedConsumer } from './consumers/tenant-suspended.consumer';

/**
 * The broker, both outboxes' relay, and People's and Organization's notices
 * this service acts on.
 *
 * At bootstrap: connect (never throws - the service runs with the broker
 * down), register the consumers so every reconnect re-attaches them, start
 * the relay. At destroy, before the pool closes: stop the relay, then the broker.
 */
export const CONSUMERS = Symbol('CONSUMERS');

type Config = ConfigService<AppConfig, true>;

@Module({
  imports: [CryptoModule, DatabaseModule, ObservabilityModule, ClientsModule],
  providers: [
    { provide: Broker, useFactory: (c: Config) => new Broker(c.get('BROKER_URL', { infer: true })), inject: [ConfigService] },
    Relay,
    OutboxService,
    {
      provide: DeliveryOutboxService,
      useFactory: (cipher: OutboxCipher, c: Config, metrics: Metrics) =>
        new DeliveryOutboxService(cipher, c.get('DELIVERY_CEILING_HOURS', { infer: true }), metrics),
      inject: [OutboxCipher, ConfigService, Metrics],
    },
    {
      provide: CONSUMERS,
      useFactory: (broker: Broker, db: TenantTransaction, outbox: OutboxService, deliveries: DeliveryOutboxService, people: PeopleClient, organization: OrganizationClient, c: Config) => {
        const access = new ClientAccessService(db, people, organization, deliveries, outbox, c);
        return [
          staffDeactivatedConsumer(broker, db, outbox),
          tenantSuspendedConsumer(broker, db, outbox),
          tenantReactivatedConsumer(broker, db),
          enrollmentCompletedConsumer(broker, db, access),
          clientDeactivatedConsumer(broker, db, access),
        ];
      },
      inject: [Broker, TenantTransaction, OutboxService, DeliveryOutboxService, PeopleClient, OrganizationClient, ConfigService],
    },
  ],
  exports: [Broker, Relay, DeliveryOutboxService, OutboxService],
})
export class MessagingModule implements OnApplicationBootstrap, OnModuleDestroy {
  constructor(
    private readonly broker: Broker,
    private readonly relay: Relay,
    @Inject(CONSUMERS) private readonly consumers: ReadonlyArray<{ start(): Promise<void> }>,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.broker.start();
    for (const c of this.consumers) await c.start();
    this.relay.start(this.config.get('RELAY_INTERVAL_MS', { infer: true }));
  }

  async onModuleDestroy(): Promise<void> {
    this.relay.stop();
    await this.broker.stop();
  }
}
