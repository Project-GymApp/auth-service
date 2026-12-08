import { Controller, Get, Header } from '@nestjs/common';
import { HealthCheck, HealthCheckService, type HealthCheckResult } from '@nestjs/terminus';
import { Metrics } from '../observability/metrics';
import { DatabaseHealthIndicator } from './database-health.indicator';

/**
 * Health and metrics on the management port, 8183 (research R-014).
 *
 * Liveness is always up. Readiness is this service's own database and
 * nothing else (FR-095): People, Organization and the broker being down never
 * make it unready. Role, catalog and authorization operations need only the
 * database (FR-093); operations that need a dependency refuse on their own,
 * and an orchestrator must not stop routing to a service that can still serve.
 */
@Controller()
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly database: DatabaseHealthIndicator,
    private readonly metrics: Metrics,
  ) {}

  @Get('health/live')
  @HealthCheck()
  live(): Promise<HealthCheckResult> {
    return this.health.check([]);
  }

  @Get('health/ready')
  @HealthCheck()
  ready(): Promise<HealthCheckResult> {
    return this.health.check([() => this.database.isHealthy('database')]);
  }

  @Get('metrics')
  @Header('Content-Type', 'text/plain; version=0.0.4')
  scrape(): Promise<string> {
    return this.metrics.scrape();
  }
}
