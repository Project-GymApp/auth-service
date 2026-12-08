import type { Capability, EmailAddress } from '../../common/sensitive';
import type { MessageType } from './message-type.interface';

export interface DeliveryRequest {
  readonly tenantId: string;
  readonly type: MessageType;
  readonly to: EmailAddress;
  readonly variables: Record<string, string>;
  readonly capability?: Capability;
  readonly capabilityExpiresAt?: Date;
}
