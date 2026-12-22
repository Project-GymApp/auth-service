import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/app-config';
import type { EntityManager } from 'typeorm';
import { Operator } from '../operators/entities/operator.entity';
import { Credential } from './entities/credential.entity';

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

  async recordFailure(em: EntityManager, id: string, account: typeof Credential | typeof Operator = Credential): Promise<boolean> {
    const credential = await em.findOne<Credential | Operator>(account, { where: { id }, lock: { mode: 'pessimistic_write' } });
    if (!credential || this.isLocked(credential.lockedUntil)) return false;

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

  async recordSuccess(em: EntityManager, credentialId: string): Promise<void> {
    await em.update(
      Credential,
      { id: credentialId },
      { failedAttempts: 0, lockedUntil: null, lastLoginAt: () => 'now()', updatedAt: () => 'now()' },
    );
  }
}
