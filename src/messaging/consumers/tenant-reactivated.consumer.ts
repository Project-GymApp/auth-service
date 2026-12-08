import { z } from 'zod';
import type { TenantTransaction } from '../../database/tenant-transaction.service';
import type { Broker } from '../broker.service';
import type { ConsumerOptions } from '../interfaces/consumer-options.interface';
import { Consumer } from './consumer';

/**
 * `organization.tenant.reactivated` (research R-011): nothing to change.
 * Sign-in asks C7a and renewal asks C7 on every call, so a reactivated gym
 * can sign in again the moment Organization says so. The message is still
 * validated - one without a tenant is dead-lettered like any other.
 */
const payload = z.object({}).passthrough();

export function tenantReactivatedConsumer(broker: Broker, db: TenantTransaction, options?: ConsumerOptions) {
  return new Consumer(broker, db, 'auth.organization.tenant-reactivated', payload, async () => undefined, options);
}
