import { z } from 'zod';
import type { Tx } from '../../database/db';
import type { Broker } from '../broker.service';
import type { Consumed } from '../interfaces/consumed.interface';
import type { ConsumerOptions } from '../interfaces/consumer-options.interface';
import type { OutboxService } from '../outbox.service';
import { Consumer } from './consumer';

/**
 * `people.staff.deactivated` (FR-006, FR-039, 001 FR-221b, research R-011).
 *
 * Revokes the employee's live refresh tokens and destroys their credential;
 * the database cascades the destruction to their secret-setting capabilities.
 * Their current access token runs out within its stated lifetime (FR-038).
 * Notices are written only when rows changed, so a redelivery produces no
 * second audit record. An employee who never held a credential is normal and
 * acknowledged as nothing to do.
 */
const payload = z.object({ staffId: z.string().uuid() }).passthrough();

async function onStaffDeactivated(outbox: OutboxService, tx: Tx, event: Consumed<z.infer<typeof payload>>): Promise<void> {
  const staffId = event.payload.staffId.toLowerCase();

  const revoked = await tx.query<{ live: boolean }>(
    `UPDATE refresh_tokens SET revoked_at = now(), revoked_reason = 'STAFF_DEACTIVATED'
      WHERE staff_id = $1 AND revoked_at IS NULL
     RETURNING expires_at > now() AS live`,
    [staffId],
  );
  if (revoked.rows.some((r) => r.live)) {
    await outbox.notice(tx, {
      tenantId: event.tenantId,
      eventType: 'auth.session.revoked',
      actorStaffId: null,
      payload: { staffId, reason: 'STAFF_DEACTIVATED' },
    });
  }

  const destroyed = await tx.query('DELETE FROM credentials WHERE staff_id = $1', [staffId]);
  if (destroyed.rowCount) {
    await outbox.notice(tx, {
      tenantId: event.tenantId,
      eventType: 'auth.credential.destroyed',
      actorStaffId: null,
      payload: { staffId },
    });
  }
}

export function staffDeactivatedConsumer(broker: Broker, outbox: OutboxService, options?: ConsumerOptions) {
  return new Consumer(broker, 'auth.people.staff-deactivated', payload, (tx, event) => onStaffDeactivated(outbox, tx, event), options);
}
