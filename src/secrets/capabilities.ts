import { randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { newCapability, sha256 } from '../crypto/tokens';
import type { Capability } from '../common/sensitive/capability';
import { Credential } from '../sign-in/entities/credential.entity';
import { SecretCapability } from './entities/secret-capability.entity';

/**
 * Secret-setting capabilities.
 *
 * Stored as SHA-256 only. Issuing one supersedes every live one of the same
 * credential, so only the newest link ever works. Expiry is `expires_at`,
 * never a write.
 */
type Occasion = SecretCapability['occasion'];

interface Issued {
  readonly capability: Capability;
  readonly expiresAt: Date;
}

interface LiveCapability {
  readonly id: string;
  readonly credentialId: string;
  readonly occasion: Occasion;
  readonly userId: string;
  readonly staffId: string | null;
  readonly clientId: string | null;
  /** EMAIL_CHANGE only: the requested address, sealed with the row id as associated data. */
  readonly pendingEmail: Buffer | null;
}

export async function issueCapability(
  em: EntityManager,
  tenantId: string,
  credentialId: string,
  occasion: Occasion,
  lifetimeMs: number,
  /** EMAIL_CHANGE: seals the new address under the row's id. */
  sealPendingEmail?: (rowId: string) => Buffer,
): Promise<Issued> {
  await em
    .createQueryBuilder()
    .update(SecretCapability)
    .set({ retiredAt: () => 'now()', retiredReason: 'SUPERSEDED' })
    .where('credential_id = :credentialId AND retired_at IS NULL AND expires_at > now()', { credentialId })
    .execute();
  const capability = newCapability();
  const expiresAt = new Date(Date.now() + lifetimeMs);
  const id = randomUUID();
  await em.insert(SecretCapability, {
    id,
    tenantId,
    credentialId,
    occasion,
    tokenHash: sha256(capability),
    expiresAt,
    pendingEmail: sealPendingEmail ? sealPendingEmail(id) : null,
  });
  return { capability, expiresAt };
}

/** The capability if it is live in this tenant: not used, not superseded, not expired. */
export async function findLiveCapability(em: EntityManager, capability: Capability): Promise<LiveCapability | null> {
  const live = await em
    .createQueryBuilder(SecretCapability, 'c')
    .innerJoin(Credential, 'cr', 'cr.tenantId = c.tenantId AND cr.id = c.credentialId')
    .select('c.id', 'id')
    .addSelect('c.credentialId', 'credentialId')
    .addSelect('c.occasion', 'occasion')
    .addSelect('cr.userId', 'userId')
    .addSelect('cr.staffId', 'staffId')
    .addSelect('cr.clientId', 'clientId')
    .addSelect('c.pendingEmail', 'pendingEmail')
    .where('c.tokenHash = :hash AND c.retiredAt IS NULL AND c.expiresAt > now()', { hash: sha256(capability) })
    .getRawOne<LiveCapability>();
  return live ?? null;
}

/** Retires it as used, only if still live. False when another request got there first. */
export async function retireUsed(em: EntityManager, capabilityId: string): Promise<boolean> {
  const { affected } = await em
    .createQueryBuilder()
    .update(SecretCapability)
    .set({ retiredAt: () => 'now()', retiredReason: 'USED' })
    .where('id = :capabilityId AND retired_at IS NULL AND expires_at > now()', { capabilityId })
    .execute();
  return affected === 1;
}
