import type { AuthEventType } from './auth-event-type.interface';

export interface Notice {
  readonly tenantId: string;
  readonly eventType: AuthEventType;
  readonly actorStaffId: string | null;
  readonly payload: Record<string, string | null>;
}
