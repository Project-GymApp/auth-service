import type { ClientAccessService } from '../../client-access/client-access.service';
import { parseAs } from '../../common/validation/parse-as';
import type { TenantTransaction } from '../../database/tenant-transaction.service';
import type { Broker } from '../broker.service';
import { EnrollmentCompletedPayloadDto } from '../dto/enrollment-completed-payload.dto';
import type { ConsumerOptions } from '../interfaces/consumer-options.interface';
import { Consumer } from './consumer';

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
