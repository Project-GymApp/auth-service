import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { type EntityManager, IsNull } from 'typeorm';
import type { Capability } from '../common/sensitive/capability';
import { EmailAddress } from '../common/sensitive/email-address';
import { ApiError } from '../common/errors/api-error';
import { newCapability, sha256Hex } from '../crypto/tokens';
import { Totp } from '../crypto/totp.service';
import { DeliveryOutboxService } from '../messaging/delivery-outbox.service';
import { Operator } from './entities/operator.entity';
import { OperatorLink } from './entities/operator-link.entity';
import type { LiveLink } from './interfaces/live-link.interface';

const LIFETIME_MS = { INVITATION: 72 * 3_600_000, RECOVERY: 30 * 60_000 } as const;
const MESSAGE = { INVITATION: 'OPERATOR_INVITATION', RECOVERY: 'OPERATOR_RECOVERY' } as const;

export function linkNotUsable(): ApiError {
  return new ApiError(410, 'link-not-usable', 'This link can no longer be used');
}

@Injectable()
export class OperatorLinksService {
  constructor(
    private readonly totp: Totp,
    private readonly deliveries: DeliveryOutboxService,
  ) {}

  async send(em: EntityManager, operator: Operator, kind: OperatorLink['kind']): Promise<void> {
    await em.update(OperatorLink, { operatorId: operator.id, kind, usedAt: IsNull(), retiredAt: IsNull() }, { retiredAt: () => 'now()' });
    const id = randomUUID();
    const capability = newCapability();
    const expiresAt = new Date(Date.now() + LIFETIME_MS[kind]);
    await em.insert(OperatorLink, {
      id,
      operatorId: operator.id,
      kind,
      secretHash: sha256Hex(capability),
      totpSecret: kind === 'INVITATION' ? this.totp.seal(this.totp.newKey(), id) : null,
      expiresAt,
    });
    await this.deliveries.write(em, {
      tenantId: null,
      type: MESSAGE[kind],
      to: new EmailAddress(operator.email),
      variables: { operatorName: operator.name },
      capability,
      capabilityExpiresAt: expiresAt,
    });
  }

  async live(em: EntityManager, secret: Capability, kind: OperatorLink['kind']): Promise<LiveLink> {
    const link = await em
      .createQueryBuilder(OperatorLink, 'l')
      .where({ secretHash: sha256Hex(secret), kind, usedAt: IsNull(), retiredAt: IsNull() })
      .andWhere('now() < l.expiresAt')
      .getOne();
    if (!link) throw linkNotUsable();
    return { link, operator: await em.findOneByOrFail(Operator, { id: link.operatorId }) };
  }

  async use(em: EntityManager, linkId: string): Promise<void> {
    const { affected } = await em
      .createQueryBuilder()
      .update(OperatorLink)
      .set({ usedAt: () => 'now()' })
      .where('id = :linkId AND used_at IS NULL AND retired_at IS NULL AND now() < expires_at', { linkId })
      .execute();
    if (affected !== 1) throw linkNotUsable();
  }

  async retireAll(em: EntityManager, operatorId: string): Promise<void> {
    await em.update(OperatorLink, { operatorId, usedAt: IsNull(), retiredAt: IsNull() }, { retiredAt: () => 'now()' });
  }
}
