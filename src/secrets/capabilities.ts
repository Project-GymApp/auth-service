import type { EntityManager } from 'typeorm';
import { newCapability, sha256 } from '../crypto/tokens';
import type { Capability } from '../common/sensitive';

/**
 * Secret-setting capabilities (FR-009, FR-010, research R-008).
 *
 * Stored as SHA-256 only. Issuing one supersedes every live one of the same
 * credential, so only the newest link ever works. Expiry is `expires_at`,
 * never a write.
 */
type Occasion = 'ACTIVATION' | 'RECOVERY';

interface Issued {
  readonly capability: Capability;
  readonly expiresAt: Date;
}

interface LiveCapability {
  readonly id: string;
  readonly credentialId: string;
  readonly occasion: Occasion;
  readonly userId: string;
  readonly staffId: string;
}

export async function issueCapability(
  em: EntityManager,
  tenantId: string,
  credentialId: string,
  occasion: Occasion,
  lifetimeMs: number,
): Promise<Issued> {
  await em.query(
    `UPDATE secret_capabilities SET retired_at = now(), retired_reason = 'SUPERSEDED'
      WHERE credential_id = $1 AND retired_at IS NULL AND expires_at > now()`,
    [credentialId],
  );
  const capability = newCapability();
  const expiresAt = new Date(Date.now() + lifetimeMs);
  await em.query(
    `INSERT INTO secret_capabilities (tenant_id, credential_id, occasion, token_hash, expires_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [tenantId, credentialId, occasion, sha256(capability), expiresAt],
  );
  return { capability, expiresAt };
}

/** The capability if it is live in this tenant: not used, not superseded, not expired. */
export async function findLiveCapability(em: EntityManager, capability: Capability): Promise<LiveCapability | null> {
  const rows = await em.query<{ id: string; credential_id: string; occasion: Occasion; user_id: string; staff_id: string }[]>(
    `SELECT c.id, c.credential_id, c.occasion, cr.user_id, cr.staff_id
       FROM secret_capabilities c
       JOIN credentials cr ON cr.tenant_id = c.tenant_id AND cr.id = c.credential_id
      WHERE c.token_hash = $1 AND c.retired_at IS NULL AND c.expires_at > now()`,
    [sha256(capability)],
  );
  const r = rows[0];
  return r ? { id: r.id, credentialId: r.credential_id, occasion: r.occasion, userId: r.user_id, staffId: r.staff_id } : null;
}

/** Retires it as used, only if still live. False when another request got there first. */
export async function retireUsed(em: EntityManager, capabilityId: string): Promise<boolean> {
  const [, retired] = await em.query<[unknown[], number]>(
    `UPDATE secret_capabilities SET retired_at = now(), retired_reason = 'USED'
      WHERE id = $1 AND retired_at IS NULL AND expires_at > now()`,
    [capabilityId],
  );
  return retired === 1;
}
