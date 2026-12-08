import { Injectable } from '@nestjs/common';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { OutboxCipher } from '../crypto/outbox-cipher.service';
import { Metrics } from '../observability/metrics';
import { Logger, errorCode } from '../observability/logging';
import { outboundTraceparent } from '../observability/correlation';
import { Broker } from './broker.service';
import type { DeliveryPayload } from './interfaces/delivery-payload.interface';
import type { MessageType } from './interfaces/message-type.interface';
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

interface NoticeRow {
  id: string;
  tenant_id: string | null;
  event_type: string;
  payload: unknown;
}

interface DeliveryRow {
  id: string;
  tenant_id: string;
  message_type: MessageType;
  ciphertext: Buffer;
  iv: Buffer;
  auth_tag: Buffer;
  not_after: Date;
  occurred_at: Date;
}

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
      const rows = await em.query<NoticeRow[]>(
        `SELECT id, tenant_id, event_type, payload FROM outbox
          WHERE published_at IS NULL ORDER BY occurred_at LIMIT $1 FOR UPDATE SKIP LOCKED`,
        [BATCH],
      );
      for (const row of rows) {
        try {
          await this.broker.publish(AUTH_EXCHANGE, row.event_type, row.payload, { messageId: row.id });
        } catch {
          await em.query('UPDATE outbox SET attempts = attempts + 1 WHERE id = $1', [row.id]);
          return; // keep order: nothing after a failed notice goes out before it
        }
        await em.query('UPDATE outbox SET published_at = now() WHERE id = $1', [row.id]);
        this.metrics.notice(row.tenant_id, row.event_type);
      }
    });
  }

  async drainDeliveries(): Promise<void> {
    await this.db.system(async (em) => {
      const [expired] = await em.query<[{ tenant_id: string; message_type: string }[], number]>(
        'DELETE FROM delivery_outbox WHERE not_after <= now() RETURNING tenant_id, message_type',
      );
      for (const r of expired) this.metrics.delivery(r.tenant_id, r.message_type, 'expired_unpublished');

      // Fewest attempts first: delivery requests are independent, so a row that
      // keeps failing - one sealed under a retired key never will succeed - must
      // not hold back new ones until it expires.
      const rows = await em.query<DeliveryRow[]>(
        `SELECT id, tenant_id, message_type, ciphertext, iv, auth_tag, not_after, occurred_at
           FROM delivery_outbox ORDER BY attempts, occurred_at LIMIT $1 FOR UPDATE SKIP LOCKED`,
        [BATCH],
      );
      for (const row of rows) {
        const ttlMs = row.not_after.getTime() - Date.now();
        if (ttlMs <= 0) {
          await em.query('DELETE FROM delivery_outbox WHERE id = $1', [row.id]);
          this.metrics.delivery(row.tenant_id, row.message_type, 'expired_unpublished');
          continue;
        }
        try {
          const payload = JSON.parse(
            this.cipher.open({ ciphertext: row.ciphertext, iv: row.iv, authTag: row.auth_tag }, row.id),
          ) as DeliveryPayload;
          // 005 contracts/delivery.md: eventId is the row id, so a republish
          // after a crash is recognisably the same request.
          const envelope = {
            eventId: row.id,
            eventType: 'notification.message.send',
            eventVersion: 1,
            tenantId: row.tenant_id,
            occurredAt: row.occurred_at.toISOString(),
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
          await em.query('UPDATE delivery_outbox SET attempts = attempts + 1 WHERE id = $1', [row.id]);
          this.metrics.delivery(row.tenant_id, row.message_type, 'publish_failed');
          continue;
        }
        await em.query('DELETE FROM delivery_outbox WHERE id = $1', [row.id]);
        this.metrics.delivery(row.tenant_id, row.message_type, 'published');
      }
    });
  }
}
