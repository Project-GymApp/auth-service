import type { MessageType } from './message-type.interface';

/** What is sealed, and what the relay publishes as the 005 payload. */
export interface DeliveryPayload {
  type: MessageType;
  to: string;
  variables: Record<string, string>;
  capability?: string;
  capabilityExpiresAt?: string;
}
