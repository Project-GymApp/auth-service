import { Injectable } from '@nestjs/common';
import { HealthIndicatorService } from '@nestjs/terminus';
import { TenantTransaction } from '../database/tenant-transaction.service';

/** Up when this service's own database answers. The failure carries no detail: a driver error can name hosts and roles. */
@Injectable()
export class DatabaseHealthIndicator {
  constructor(
    private readonly indicator: HealthIndicatorService,
    private readonly db: TenantTransaction,
  ) {}

  async isHealthy(key: string) {
    const check = this.indicator.check(key);
    try {
      // Raw SQL: readiness asks only whether the database answers; no table is involved.
      await this.db.system((em) => em.query('SELECT 1'));
      return check.up();
    } catch {
      return check.down();
    }
  }
}
