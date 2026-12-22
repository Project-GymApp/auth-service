import type { TenantTransaction } from '../../database/tenant-transaction.service';
import type { Broker } from '../broker.service';
import type { ConsumerOptions } from '../interfaces/consumer-options.interface';
import { Consumer } from './consumer';

export function tenantReactivatedConsumer(broker: Broker, db: TenantTransaction, options?: ConsumerOptions) {
  return new Consumer(broker, db, 'auth.organization.tenant-reactivated', (p) => p, async () => undefined, options);
}
