import { z } from 'zod';
import type { Tx } from '../../persistence/db';
import { writeNotice } from '../outbox';
import type { Broker } from '../broker';
import { Consumer, type Consumed, type ConsumerOptions } from './consumer';

/**
 * `organization.tenant.suspended` (FR-039, FR-040, FR-078, research R-011).
 *
 * Revokes every live refresh token in the tenant, so the renewal window ends
 * now; access tokens run out within their stated lifetime. No local state
 * records the suspension: sign-in and renewal refuse because C7a and C7 say
 * so, not because this service remembers.
 */
const payload = z.object({}).passthrough();

export async function onTenantSuspended(tx: Tx, event: Consumed<z.infer<typeof payload>>): Promise<void> {
  const revoked = await tx.query<{ live: boolean }>(
    `UPDATE refresh_tokens SET revoked_at = now(), revoked_reason = 'TENANT_SUSPENDED'
      WHERE revoked_at IS NULL
     RETURNING expires_at > now() AS live`,
  );
  if (revoked.rows.some((r) => r.live)) {
    await writeNotice(tx, {
      tenantId: event.tenantId,
      eventType: 'auth.session.revoked',
      actorStaffId: null,
      payload: { staffId: null, reason: 'TENANT_SUSPENDED' },
    });
  }
}

export function tenantSuspendedConsumer(broker: Broker, options?: ConsumerOptions) {
  return new Consumer(broker, 'auth.organization.tenant-suspended', payload, onTenantSuspended, options);
}
