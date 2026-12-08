import { z } from 'zod';
import type { Tx } from '../../database/db';
import type { Broker } from '../broker.service';
import type { Consumed } from '../interfaces/consumed.interface';
import type { ConsumerOptions } from '../interfaces/consumer-options.interface';
import type { OutboxService } from '../outbox.service';
import { Consumer } from './consumer';

/**
 * `organization.tenant.suspended` (FR-039, FR-040, FR-078, research R-011).
 *
 * Revokes every live refresh token in the tenant, so the renewal window ends
 * now; access tokens run out within their stated lifetime. No local state
 * records the suspension: sign-in and renewal refuse because C7a and C7 say
 * so, not because this service remembers.
 */
const payload = z.object({}).passthrough();

async function onTenantSuspended(outbox: OutboxService, tx: Tx, event: Consumed<z.infer<typeof payload>>): Promise<void> {
  const revoked = await tx.query<{ live: boolean }>(
    `UPDATE refresh_tokens SET revoked_at = now(), revoked_reason = 'TENANT_SUSPENDED'
      WHERE revoked_at IS NULL
     RETURNING expires_at > now() AS live`,
  );
  if (revoked.rows.some((r) => r.live)) {
    await outbox.notice(tx, {
      tenantId: event.tenantId,
      eventType: 'auth.session.revoked',
      actorStaffId: null,
      payload: { staffId: null, reason: 'TENANT_SUSPENDED' },
    });
  }
}

export function tenantSuspendedConsumer(broker: Broker, outbox: OutboxService, options?: ConsumerOptions) {
  return new Consumer(broker, 'auth.organization.tenant-suspended', payload, (tx, event) => onTenantSuspended(outbox, tx, event), options);
}
