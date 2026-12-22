import type { Capability } from '../../common/sensitive/capability';
import type { EmailAddress } from '../../common/sensitive/email-address';
import type { MessageType } from './message-type.interface';

export interface DeliveryRequest {
  readonly tenantId: string | null;
  readonly type: MessageType;
  readonly to: EmailAddress;
  readonly variables: Record<string, string>;
  readonly capability?: Capability;
  readonly capabilityExpiresAt?: Date;
}
