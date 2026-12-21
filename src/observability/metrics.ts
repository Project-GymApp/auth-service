import { Injectable } from '@nestjs/common';
import { Counter, Registry } from 'prom-client';
import type { DeliveryOutcome } from './interfaces/delivery-outcome.interface';
import type { Flow } from './interfaces/flow.interface';

/**
 * Aggregate metrics.
 *
 * Every series carries a `tenant` label - hundreds of gyms is low cardinality
 * - set to `unresolved` when no tenant was established: an unknown short code,
 * an unparseable refresh token. No label ever carries an identifier, address,
 * user, staff member or token value; outcome classes are a closed set.
 *
 * Delivery: only what this service can see - written, published, failed to
 * publish, expired unpublished. Whether a message reached an inbox is
 * Notification's to observe.
 */
export const UNRESOLVED = 'unresolved';


@Injectable()
export class Metrics {
  readonly registry = new Registry();

  private readonly outcomes = new Counter({
    name: 'auth_outcomes_total',
    help: 'Sign-in, renewal, recovery and capability outcomes, by class',
    labelNames: ['tenant', 'flow', 'outcome'] as const,
    registers: [this.registry],
  });

  private readonly lockouts = new Counter({
    name: 'auth_lockouts_total',
    help: 'Credentials locked after repeated failures',
    labelNames: ['tenant'] as const,
    registers: [this.registry],
  });

  private readonly rateLimited = new Counter({
    name: 'auth_rate_limited_total',
    help: 'Requests refused by a rate limit',
    labelNames: ['tenant', 'limit'] as const,
    registers: [this.registry],
  });

  private readonly deliveries = new Counter({
    name: 'auth_delivery_requests_total',
    help: 'Delivery requests to Notification, by the outcomes this service can observe',
    labelNames: ['tenant', 'type', 'outcome'] as const,
    registers: [this.registry],
  });

  private readonly notices = new Counter({
    name: 'auth_notices_published_total',
    help: 'Notices published from the outbox',
    labelNames: ['tenant', 'event_type'] as const,
    registers: [this.registry],
  });

  outcome(tenant: string | undefined, flow: Flow, outcome: string): void {
    this.outcomes.inc({ tenant: tenant ?? UNRESOLVED, flow, outcome });
  }

  /** Without a tenant, an operator's account: a gym's credential always has one. */
  lockout(tenant?: string): void {
    this.lockouts.inc({ tenant: tenant ?? UNRESOLVED });
  }

  limited(tenant: string | undefined, limit: 'per_credential' | 'per_origin'): void {
    this.rateLimited.inc({ tenant: tenant ?? UNRESOLVED, limit });
  }

  delivery(tenant: string | null, type: string, outcome: DeliveryOutcome): void {
    this.deliveries.inc({ tenant: tenant ?? UNRESOLVED, type, outcome });
  }

  notice(tenant: string | null, eventType: string): void {
    this.notices.inc({ tenant: tenant ?? UNRESOLVED, event_type: eventType });
  }

  async scrape(): Promise<string> {
    return this.registry.metrics();
  }
}
