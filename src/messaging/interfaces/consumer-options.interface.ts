export interface ConsumerOptions {
  readonly attempts: number;
  readonly retryDelayMs: number;
}
