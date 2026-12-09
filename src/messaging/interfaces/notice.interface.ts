import type { AuthEventType } from './auth-event-type.interface';

export interface Notice {
  readonly tenantId: string;
  readonly eventType: AuthEventType;
  /** Null for a SYSTEM action. */
  readonly actorStaffId: string | null;
  readonly payload: Record<string, string | null>;
}
