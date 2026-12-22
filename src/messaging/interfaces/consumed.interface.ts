export interface Consumed<P> {
  readonly eventId: string;
  readonly eventType: string;
  readonly tenantId: string;
  readonly occurredAt: Date;
  readonly payload: P;
}
