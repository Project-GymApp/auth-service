import { Injectable } from '@nestjs/common';
import { HealthIndicatorService } from '@nestjs/terminus';
import { asSystem } from '../database/db';

/** Up when this service's own database answers. The failure carries no detail: a driver error can name hosts and roles. */
@Injectable()
export class DatabaseHealthIndicator {
  constructor(private readonly indicator: HealthIndicatorService) {}

  async isHealthy(key: string) {
    const check = this.indicator.check(key);
    try {
      await asSystem((tx) => tx.query('SELECT 1'));
      return check.up();
    } catch {
      return check.down();
    }
  }
}
