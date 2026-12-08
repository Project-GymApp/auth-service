import { Injectable } from '@nestjs/common';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { OutboxCipher } from '../crypto/outbox-cipher.service';
import { DeliveryOutbox } from './entities/delivery-outbox.entity';
import { Outbox } from './entities/outbox.entity';
import { Metrics } from '../observability/metrics';
import { Logger, errorCode } from '../observability/logging';
import { outboundTraceparent } from '../observability/correlation';
import { Broker } from './broker.service';
import type { DeliveryPayload } from './interfaces/delivery-payload.interface';
import { AUTH_EXCHANGE, NOTIFICATION_EXCHANGE, SEND_ROUTING_KEY } from './topology';

/**
 * Drains both outboxes to the broker as a system actor (research R-009, R-010).
 *
 * Notices: in occurrence order, marked `published_at` after the broker
 * confirms. At-least-once - a crash between confirm and commit republishes,
 * which is why consumers deduplicate on eventId. A failure stops the batch so
 * order is kept.
 *
 * Delivery requests: decrypted, published persistent with `expiration` = the
 * time left to `not_after`, and DELETED on the broker's confirm - never marked
 * sent, so once drained the table is empty (SC-005). A failed publish leaves
 * the row for the next pass. A row past `not_after` is deleted unpublished: an
 * expired capability is worthless to the recipient and dangerous to keep.
 */
const BATCH = 100;

@Injectable()
export class Relay {
  private timer?: NodeJS.Timeout;
  private running = false;
  private readonly log = new Logger('relay');

  constructor(
    private readonly db: TenantTransaction,
    private readonly broker: Broker,
    private readonly cipher: OutboxCipher,
    private readonly metrics: Metrics,
  ) {}

  start(intervalMs: number): void {
    this.timer = setInterval(() => void this.drain(), intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  /** One pass over both outboxes. Never throws; a database or broker outage waits for the next pass. */
  async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.drainNotices();
      await this.drainDeliveries();
    } catch (err) {
      this.log.warn('relay pass failed', { failureClass: errorCode(err) });
    } finally {
      this.running = false;
    }
  }

  async drainNotices(): Promise<void> {
    await this.db.system(async (em) => {
      const rows = await em
        .createQueryBuilder(Outbox, 'o')
        .where('o.publishedAt IS NULL')
        .orderBy('o.occurredAt')
        .limit(BATCH)
        .setLock('pessimistic_write')
        .setOnLocked('skip_locked')
        .getMany();
      for (const row of rows) {
        try {
          await this.broker.publish(AUTH_EXCHANGE, row.eventType, row.payload, { messageId: row.id });
        } catch {
          await em.update(Outbox, { id: row.id }, { attempts: () => 'attempts + 1' });
          return; // keep order: nothing after a failed notice goes out before it
        }
        await em.update(Outbox, { id: row.id }, { publishedAt: () => 'now()' });
        this.metrics.notice(row.tenantId, row.eventType);
      }
    });
  }

  async drainDeliveries(): Promise<void> {
    await this.db.system(async (em) => {
      const { raw: expired } = await em
        .createQueryBuilder()
        .delete()
        .from(DeliveryOutbox)
        .where('not_after <= now()')
        .returning('tenant_id AS "tenantId", message_type AS "messageType"')
        .execute();
      for (const r of expired as { tenantId: string; messageType: string }[]) this.metrics.delivery(r.tenantId, r.messageType, 'expired_unpublished');

      // Fewest attempts first: delivery requests are independent, so a row that
      // keeps failing - one sealed under a retired key never will succeed - must
      // not hold back new ones until it expires.
      const rows = await em
        .createQueryBuilder(DeliveryOutbox, 'd')
        .orderBy('d.attempts')
        .addOrderBy('d.occurredAt')
        .limit(BATCH)
        .setLock('pessimistic_write')
        .setOnLocked('skip_locked')
        .getMany();
      for (const row of rows) {
        const ttlMs = row.notAfter.getTime() - Date.now();
        if (ttlMs <= 0) {
          await em.delete(DeliveryOutbox, { id: row.id });
          this.metrics.delivery(row.tenantId, row.messageType, 'expired_unpublished');
          continue;
        }
        try {
          const payload = JSON.parse(
            this.cipher.open({ ciphertext: row.ciphertext, iv: row.iv, authTag: row.authTag }, row.id),
          ) as DeliveryPayload;
          // 005 contracts/delivery.md: eventId is the row id, so a republish
          // after a crash is recognisably the same request.
          const envelope = {
            eventId: row.id,
            eventType: 'notification.message.send',
            eventVersion: 1,
            tenantId: row.tenantId,
            occurredAt: row.occurredAt.toISOString(),
            actorType: 'SYSTEM',
            actorStaffId: null,
            traceparent: outboundTraceparent(),
            payload,
          };
          await this.broker.publish(NOTIFICATION_EXCHANGE, SEND_ROUTING_KEY, envelope, {
            messageId: row.id,
            expiration: String(Math.ceil(ttlMs)),
          });
        } catch {
          await em.update(DeliveryOutbox, { id: row.id }, { attempts: () => 'attempts + 1' });
          this.metrics.delivery(row.tenantId, row.messageType, 'publish_failed');
          continue;
        }
        await em.delete(DeliveryOutbox, { id: row.id });
        this.metrics.delivery(row.tenantId, row.messageType, 'published');
      }
    });
  }
}
