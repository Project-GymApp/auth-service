import { randomBytes } from 'node:crypto';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { argon2id, hash, verify } from 'argon2';
import { Secret } from '../common/sensitive';

/**
 * Password hashing (011 R-708): Argon2id at OWASP's minimum - 19 MiB, 2
 * passes, 1 lane. The stored string carries the parameters:
 *
 *   $argon2id$v=19$m=19456,t=2,p=1$<salt>$<hash>
 *
 * Input is NFKC-normalised; Argon2 does not truncate, so every character of
 * the 12-128 counts.
 */
const OPTIONS = { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

@Injectable()
export class PasswordService implements OnModuleInit {
  /**
   * A hash of 32 random bytes nobody knows. Every refusal verifies against it -
   * no credential, no secret yet, a lock, a malformed row - so each costs one
   * Argon2 verification, the same as a wrong password (004 FR-027, SC-007).
   * Made at startup with OPTIONS, so it cannot drift from them.
   */
  private decoy!: string;

  async onModuleInit(): Promise<void> {
    this.decoy = await hash(randomBytes(32), OPTIONS);
  }

  hash(secret: Secret): Promise<string> {
    return hash(secret.reveal().normalize('NFKC'), OPTIONS);
  }

  /** Constant-time. A malformed stored value is a refusal, never a throw. */
  async verify(secret: Secret, stored: string): Promise<boolean> {
    try {
      return await verify(stored, secret.reveal().normalize('NFKC'));
    } catch {
      // Still pay for one verification, so a corrupt row is not faster than a real one.
      return this.verifyDecoy(secret);
    }
  }

  /** Costs what a real verification costs, and always fails. */
  async verifyDecoy(secret: Secret): Promise<false> {
    await verify(this.decoy, secret.reveal().normalize('NFKC'));
    return false;
  }
}
