export interface Consumed<P> {
  readonly eventId: string;
  readonly eventType: string;
  readonly tenantId: string;
  /** When it happened, which may be well before it is read. */
  readonly occurredAt: Date;
  readonly payload: P;
}
