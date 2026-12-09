export interface LogContext {
  readonly tenantId?: string;
  readonly outcome?: string;
  readonly failureClass?: string;
  readonly detail?: string;
  readonly eventType?: string;
  readonly attempt?: number;
}
