import type { Capability } from '../../common/sensitive/capability';
import type { EmailAddress } from '../../common/sensitive/email-address';
import type { MessageType } from './message-type.interface';

export interface DeliveryRequest {
  /** Null only for a message to one of Virtue's operators (015). */
  readonly tenantId: string | null;
  readonly type: MessageType;
  readonly to: EmailAddress;
  readonly variables: Record<string, string>;
  readonly capability?: Capability;
  readonly capabilityExpiresAt?: Date;
}
