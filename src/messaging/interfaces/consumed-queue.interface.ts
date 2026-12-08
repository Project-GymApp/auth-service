export interface ConsumedQueue {
  readonly queue: string;
  readonly exchange: string;
  readonly routingKey: string;
}
