import type { TenantTransaction } from '../../database/tenant-transaction.service';
import type { Broker } from '../broker.service';
import type { ConsumerOptions } from '../interfaces/consumer-options.interface';
import { Consumer } from './consumer';

/**
 * `organization.tenant.reactivated`: nothing to change.
 * Sign-in and renewal ask Organization for the tenant's status on every call, so a reactivated gym
 * can sign in again the moment Organization says so. The message is still
 * validated - one without a tenant is dead-lettered like any other.
 */
export function tenantReactivatedConsumer(broker: Broker, db: TenantTransaction, options?: ConsumerOptions) {
  return new Consumer(broker, db, 'auth.organization.tenant-reactivated', (p) => p, async () => undefined, options);
}
