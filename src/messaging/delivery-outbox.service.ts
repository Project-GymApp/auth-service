import { randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import type { OutboxCipher } from '../crypto/outbox-cipher.service';
import type { Metrics } from '../observability/metrics';
import type { DeliveryPayload } from './interfaces/delivery-payload.interface';
import type { DeliveryRequest } from './interfaces/delivery-request.interface';

/**
 * Writes a delivery request for Notification into `delivery_outbox`, inside
 * the caller's transaction (FR-009b, research R-009).
 *
 * Address, variables and capability are sealed together; the row holds only
 * ciphertext. `not_after` is the capability's expiry - an undeliverable row
 * dies with the secret it carries - or now + the ceiling for a request with
 * no capability, so an address never waits indefinitely.
 */
export class DeliveryOutboxService {
  constructor(
    private readonly cipher: OutboxCipher,
    private readonly ceilingHours: number,
    private readonly metrics: Metrics,
  ) {}

  async write(em: EntityManager, req: DeliveryRequest): Promise<string> {
    if ((req.capability === undefined) !== (req.capabilityExpiresAt === undefined)) {
      throw new Error('a capability and its expiry travel together');
    }
    const id = randomUUID();
    const payload: DeliveryPayload = {
      type: req.type,
      to: req.to.reveal(),
      variables: req.variables,
      ...(req.capability
        ? { capability: req.capability.reveal(), capabilityExpiresAt: req.capabilityExpiresAt!.toISOString() }
        : {}),
    };
    const sealed = this.cipher.seal(JSON.stringify(payload), id);
    const notAfter = req.capabilityExpiresAt ?? new Date(Date.now() + this.ceilingHours * 3_600_000);

    await em.query(
      `INSERT INTO delivery_outbox (id, tenant_id, message_type, ciphertext, iv, auth_tag, not_after, occurred_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, now())`,
      [id, req.tenantId, req.type, sealed.ciphertext, sealed.iv, sealed.authTag, notAfter],
    );
    this.metrics.delivery(req.tenantId, req.type, 'written');
    return id;
  }
}
