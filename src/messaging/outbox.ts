import { randomUUID } from 'node:crypto';
import type { Tx } from '../persistence/db';
import { outboundTraceparent } from '../observability/correlation';

/**
 * Writes a notice into `outbox` inside the caller's transaction, so it cannot
 * be lost once the change that caused it commits, and publishing can never
 * fail that change (002's outbox, research R-010).
 *
 * The row's payload is the whole 001 envelope; the relay publishes it as is.
 * Payloads carry identifiers only (FR-076).
 */
export type AuthEventType =
  | 'auth.role.changed'
  | 'auth.staffPermissions.changed'
  | 'auth.session.revoked'
  | 'auth.credential.created'
  | 'auth.credential.destroyed'
  | 'auth.secret.changed';

export interface Notice {
  readonly tenantId: string;
  readonly eventType: AuthEventType;
  /** Null for a SYSTEM action (FR-280). */
  readonly actorStaffId: string | null;
  readonly payload: Record<string, string | null>;
}

export async function writeNotice(tx: Tx, notice: Notice): Promise<string> {
  const eventId = randomUUID();
  const occurredAt = new Date();
  const envelope = {
    eventId,
    eventType: notice.eventType,
    eventVersion: 1,
    tenantId: notice.tenantId,
    occurredAt: occurredAt.toISOString(),
    actorType: notice.actorStaffId ? 'STAFF' : 'SYSTEM',
    actorStaffId: notice.actorStaffId,
    traceparent: outboundTraceparent(),
    payload: notice.payload,
  };
  await tx.query(
    'INSERT INTO outbox (id, tenant_id, event_type, payload, occurred_at) VALUES ($1, $2, $3, $4, $5)',
    [eventId, notice.tenantId, notice.eventType, JSON.stringify(envelope), occurredAt],
  );
  return eventId;
}
