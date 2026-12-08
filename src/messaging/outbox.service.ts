import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { outboundTraceparent } from '../observability/correlation';
import type { Notice } from './interfaces/notice.interface';

/**
 * Writes a notice into `outbox` inside the caller's transaction, so it cannot
 * be lost once the change that caused it commits, and publishing can never
 * fail that change (002's outbox, research R-010).
 *
 * The row's payload is the whole 001 envelope; the relay publishes it as is.
 * Payloads carry identifiers only (FR-076).
 */
@Injectable()
export class OutboxService {
  async notice(em: EntityManager, notice: Notice): Promise<string> {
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
    await em.query(
      'INSERT INTO outbox (id, tenant_id, event_type, payload, occurred_at) VALUES ($1, $2, $3, $4, $5)',
      [eventId, notice.tenantId, notice.eventType, JSON.stringify(envelope), occurredAt],
    );
    return eventId;
  }
}
