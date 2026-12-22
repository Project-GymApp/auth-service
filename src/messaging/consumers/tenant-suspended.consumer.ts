import { type EntityManager, LessThanOrEqual } from 'typeorm';
import type { TenantTransaction } from '../../database/tenant-transaction.service';
import type { Broker } from '../broker.service';
import type { Consumed } from '../interfaces/consumed.interface';
import type { ConsumerOptions } from '../interfaces/consumer-options.interface';
import type { OutboxService } from '../outbox.service';
import { revokeRefreshTokens } from '../../sessions/sessions.service';
import { Consumer } from './consumer';

async function onTenantSuspended(outbox: OutboxService, em: EntityManager, event: Consumed<Record<string, unknown>>): Promise<void> {
  const revoked = await revokeRefreshTokens(em, { issuedAt: LessThanOrEqual(event.occurredAt) }, 'TENANT_SUSPENDED');
  if (revoked.some((r) => r.live)) {
    await outbox.notice(em, {
      tenantId: event.tenantId,
      eventType: 'auth.session.revoked',
      actorStaffId: null,
      payload: { staffId: null, reason: 'TENANT_SUSPENDED' },
    });
  }
}

export function tenantSuspendedConsumer(broker: Broker, db: TenantTransaction, outbox: OutboxService, options?: ConsumerOptions) {
  return new Consumer(broker, db, 'auth.organization.tenant-suspended', (p) => p, (em, event) => onTenantSuspended(outbox, em, event), options);
}
