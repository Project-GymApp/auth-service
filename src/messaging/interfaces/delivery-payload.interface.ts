import type { MessageType } from './message-type.interface';

export interface DeliveryPayload {
  type: MessageType;
  to: string;
  variables: Record<string, string>;
  capability?: string;
  capabilityExpiresAt?: string;
}
