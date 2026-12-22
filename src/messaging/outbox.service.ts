import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { outboundTraceparent } from '../observability/correlation';
import { Outbox } from './entities/outbox.entity';
import type { Notice } from './interfaces/notice.interface';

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
    await em.insert(Outbox, { id: eventId, tenantId: notice.tenantId, eventType: notice.eventType, payload: envelope, occurredAt });
    return eventId;
  }
}
