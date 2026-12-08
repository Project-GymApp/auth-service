import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/app-config';
import type { EntityManager } from 'typeorm';

/**
 * Lockout (FR-008, research R-006): `threshold` consecutive failures lock the
 * credential for `minutes`. A lock that has run out starts the count afresh.
 * A successful verification - or a secret set through a capability - resets
 * it. While locked, attempts are refused without being counted.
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
  async recordFailure(em: EntityManager, credentialId: string): Promise<boolean> {
    const rows = await em.query<{ failed_attempts: number; locked_until: Date | null }[]>(
      'SELECT failed_attempts, locked_until FROM credentials WHERE id = $1 FOR UPDATE',
      [credentialId],
    );
    if (!rows.length || this.isLocked(rows[0].locked_until)) return false;

    // A lock that has expired is history: this failure is the first of a new run.
    const failures = rows[0].locked_until ? 1 : rows[0].failed_attempts + 1;
    const locks = failures >= this.threshold;
    await em.query(
      `UPDATE credentials
          SET failed_attempts = $2,
              locked_until = CASE WHEN $3 THEN now() + make_interval(mins => $4) ELSE NULL END,
              updated_at = now()
        WHERE id = $1`,
      [credentialId, locks ? 0 : failures, locks, this.minutes],
    );
    return locks;
  }

  /** A verified sign-in: the run of failures ends, and the time is recorded (FR-005). */
  async recordSuccess(em: EntityManager, credentialId: string): Promise<void> {
    await em.query(
      `UPDATE credentials
          SET failed_attempts = 0, locked_until = NULL, last_login_at = now(), updated_at = now()
        WHERE id = $1`,
      [credentialId],
    );
  }
}
