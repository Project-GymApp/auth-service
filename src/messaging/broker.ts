import amqplib, { type ChannelModel, type ConfirmChannel } from 'amqplib';
import { declareTopology } from './topology';
import { Logger, errorCode } from '../observability/logging';

/**
 * Owns the broker connection and keeps it alive.
 *
 * The service MUST start and stay ready with the broker unreachable (FR-095,
 * SC-031): `start()` never throws, a drop schedules a reconnect, and readiness
 * is never tied to the broker. Work waits in the outboxes meanwhile.
 *
 * Publishing uses a confirm channel. A publish resolves only once the broker
 * has taken responsibility for the message - the relay deletes a delivery
 * request on exactly that, and on nothing weaker (research R-009).
 */
export class Broker {
  private connection?: ChannelModel;
  private channel?: ConfirmChannel;
  private stopped = false;
  private reconnectTimer?: NodeJS.Timeout;
  private readonly log = new Logger('broker');

  constructor(
    private readonly url: string,
    private readonly reconnectDelayMs = 2000,
  ) {}

  get isConnected(): boolean {
    return this.channel !== undefined;
  }

  async start(): Promise<void> {
    this.stopped = false;
    await this.connect();
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    try {
      const connection = await amqplib.connect(this.url);
      connection.on('close', () => this.handleDrop('connection closed'));
      connection.on('error', () => undefined); // 'close' always follows
      const channel = await connection.createConfirmChannel();
      channel.on('error', () => undefined);
      await declareTopology(channel);
      this.connection = connection;
      this.channel = channel;
      this.log.info('connected to broker');
    } catch (err) {
      this.handleDrop(`connect failed: ${errorCode(err)}`);
    }
  }

  private handleDrop(reason: string): void {
    this.channel = undefined;
    this.connection = undefined;
    if (this.stopped) return;
    this.log.warn('broker unavailable, will retry', { detail: reason });
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => void this.connect(), this.reconnectDelayMs);
    this.reconnectTimer.unref?.();
  }

  /** Resolves on the broker's confirm; rejects when disconnected or nacked. */
  publish(exchange: string, routingKey: string, body: unknown, options: Record<string, unknown> = {}): Promise<void> {
    const channel = this.channel;
    if (!channel) return Promise.reject(new Error('broker not connected'));
    return new Promise((resolve, reject) => {
      try {
        channel.publish(
          exchange,
          routingKey,
          Buffer.from(JSON.stringify(body)),
          { persistent: true, contentType: 'application/json', ...options },
          (err) => (err ? reject(new Error('broker refused the message')) : resolve()),
        );
      } catch {
        reject(new Error('broker channel closed'));
      }
    });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.reconnectTimer);
    try {
      await this.channel?.close();
      await this.connection?.close();
    } catch {
      // Closing a broken connection is not an error worth reporting.
    }
    this.channel = undefined;
    this.connection = undefined;
  }
}
