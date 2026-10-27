import { Controller, Get, Header, HttpCode, Res } from '@nestjs/common';
import type { Response } from 'express';
import { asSystem } from '../persistence/db';
import { Metrics } from './metrics';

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
  constructor(private readonly metrics: Metrics) {}

  @Get('health/live')
  @HttpCode(200)
  live(): { status: 'UP' } {
    return { status: 'UP' };
  }

  @Get('health/ready')
  async ready(@Res({ passthrough: true }) res: Response): Promise<{ status: 'UP' | 'DOWN' }> {
    try {
      await asSystem((tx) => tx.query('SELECT 1'));
      return { status: 'UP' };
    } catch {
      res.status(503);
      return { status: 'DOWN' };
    }
  }

  @Get('metrics')
  @Header('Content-Type', 'text/plain; version=0.0.4')
  async scrape(): Promise<string> {
    return this.metrics.scrape();
  }
}
