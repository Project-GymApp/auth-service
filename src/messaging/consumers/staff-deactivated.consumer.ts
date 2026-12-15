import type { EntityManager } from 'typeorm';
import type { TenantTransaction } from '../../database/tenant-transaction.service';
import type { Broker } from '../broker.service';
import type { Consumed } from '../interfaces/consumed.interface';
import type { ConsumerOptions } from '../interfaces/consumer-options.interface';
import type { OutboxService } from '../outbox.service';
import { revokeRefreshTokens } from '../../sessions/sessions.service';
import { IsNull, Not } from 'typeorm';
import { Credential } from '../../sign-in/entities/credential.entity';
import { StaffDeactivatedPayloadDto } from '../dto/staff-deactivated-payload.dto';
import { parseAs } from '../../common/validation/parse-as';
import { Consumer } from './consumer';

/**
 * `people.staff.deactivated`.
 *
 * Revokes the employee's live refresh tokens and destroys their credential;
 * the database cascades the destruction to their secret-setting capabilities.
 * A credential that also lets the person in as a client keeps doing so: only
 * its staff profile is cleared (013).
 * Their current access token runs out within its stated lifetime.
 * Notices are written only when rows changed, so a redelivery produces no
 * second audit record. An employee who never held a credential is normal and
 * acknowledged as nothing to do.
 */
async function onStaffDeactivated(outbox: OutboxService, em: EntityManager, event: Consumed<StaffDeactivatedPayloadDto>): Promise<void> {
  const staffId = event.payload.staffId.toLowerCase();

  const revoked = await revokeRefreshTokens(em, { staffId }, 'STAFF_DEACTIVATED');
  if (revoked.some((r) => r.live)) {
    await outbox.notice(em, {
      tenantId: event.tenantId,
      eventType: 'auth.session.revoked',
      actorStaffId: null,
      payload: { staffId, reason: 'STAFF_DEACTIVATED' },
    });
  }

  await em.update(Credential, { staffId, clientId: Not(IsNull()) }, { staffId: null, updatedAt: () => 'now()' });
  const { affected } = await em.delete(Credential, { staffId });
  if (affected) {
    await outbox.notice(em, {
      tenantId: event.tenantId,
      eventType: 'auth.credential.destroyed',
      actorStaffId: null,
      payload: { staffId },
    });
  }
}

export function staffDeactivatedConsumer(broker: Broker, db: TenantTransaction, outbox: OutboxService, options?: ConsumerOptions) {
  return new Consumer(broker, db, 'auth.people.staff-deactivated', (p) => parseAs(StaffDeactivatedPayloadDto, p), (em, event) => onStaffDeactivated(outbox, em, event), options);
}
