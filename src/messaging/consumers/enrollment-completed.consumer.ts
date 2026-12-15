import type { ClientAccessService } from '../../client-access/client-access.service';
import { parseAs } from '../../common/validation/parse-as';
import type { TenantTransaction } from '../../database/tenant-transaction.service';
import type { Broker } from '../broker.service';
import { EnrollmentCompletedPayloadDto } from '../dto/enrollment-completed-payload.dto';
import type { ConsumerOptions } from '../interfaces/consumer-options.interface';
import { Consumer } from './consumer';

/**
 * `billing.enrollment.completed` (013 R-908): a newly enrolled client is given
 * portal access with no actor. A client with access already, inactive, or
 * without an address is nothing to do, so a redelivery changes nothing.
 * ponytail: People and Organization are asked while the transaction is open;
 * split the handler if enrollments ever queue up behind slow calls.
 */
export function enrollmentCompletedConsumer(broker: Broker, db: TenantTransaction, access: ClientAccessService, options?: ConsumerOptions) {
  return new Consumer(
    broker,
    db,
    'auth.billing.enrollment-completed',
    (p) => parseAs(EnrollmentCompletedPayloadDto, p),
    async (em, event) => {
      const plan = await access.plan(event.tenantId, event.payload.clientId.toLowerCase(), true);
      if (plan) await access.apply(em, plan, null, true);
    },
    options,
  );
}
