import type { ClientAccessService } from '../../client-access/client-access.service';
import { parseAs } from '../../common/validation/parse-as';
import type { TenantTransaction } from '../../database/tenant-transaction.service';
import type { Broker } from '../broker.service';
import { ClientDeactivatedPayloadDto } from '../dto/client-deactivated-payload.dto';
import type { ConsumerOptions } from '../interfaces/consumer-options.interface';
import { Consumer } from './consumer';

export function clientDeactivatedConsumer(broker: Broker, db: TenantTransaction, access: ClientAccessService, options?: ConsumerOptions) {
  return new Consumer(
    broker,
    db,
    'auth.people.client-deactivated',
    (p) => parseAs(ClientDeactivatedPayloadDto, p),
    (em, event) => access.withdraw(em, event.tenantId, event.payload.clientId.toLowerCase(), null, 'CLIENT_DEACTIVATED'),
    options,
  );
}
