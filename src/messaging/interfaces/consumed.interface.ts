export interface Consumed<P> {
  readonly eventId: string;
  readonly eventType: string;
  readonly tenantId: string;
  readonly payload: P;
}
