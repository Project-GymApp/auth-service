import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/app-config';
import type { EntityManager } from 'typeorm';
import { Operator } from '../operators/entities/operator.entity';
import { Credential } from './entities/credential.entity';

/**
 * Lockout: `threshold` consecutive failures lock the
 * credential for `minutes`. A lock that has run out starts the count afresh.
 * A successful verification - or a secret set through a capability - resets
 * it. While locked, attempts are refused without being counted.
 *
 * An operator's account locks by the same rule and numbers (015 R-1102).
 */
@Injectable()
export class LockoutService {
  private readonly threshold: number;
  private readonly minutes: number;

  constructor(config: ConfigService<AppConfig, true>) {
    this.threshold = config.get('LOCKOUT_THRESHOLD', { infer: true });
    this.minutes = config.get('LOCKOUT_MINUTES', { infer: true });
  }

  isLocked(lockedUntil: Date | null, now = new Date()): boolean {
    return lockedUntil !== null && lockedUntil > now;
  }

  /** Counts one failure. True when this failure is the one that locked it. */
  async recordFailure(em: EntityManager, id: string, account: typeof Credential | typeof Operator = Credential): Promise<boolean> {
    const credential = await em.findOne<Credential | Operator>(account, { where: { id }, lock: { mode: 'pessimistic_write' } });
    if (!credential || this.isLocked(credential.lockedUntil)) return false;

    // A lock that has expired is history: this failure is the first of a new run.
    const failures = credential.lockedUntil ? 1 : credential.failedAttempts + 1;
    const locks = failures >= this.threshold;
    await em
      .createQueryBuilder()
      .update<Credential | Operator>(account)
      .set({
        failedAttempts: locks ? 0 : failures,
        lockedUntil: locks ? () => 'now() + make_interval(mins => :minutes)' : null,
        updatedAt: () => 'now()',
      })
      .where({ id })
      .setParameter('minutes', this.minutes)
      .execute();
    return locks;
  }

  /** A verified sign-in: the run of failures ends, and the time is recorded. */
  async recordSuccess(em: EntityManager, credentialId: string): Promise<void> {
    await em.update(
      Credential,
      { id: credentialId },
      { failedAttempts: 0, lockedUntil: null, lastLoginAt: () => 'now()', updatedAt: () => 'now()' },
    );
  }
}
