import amqplib, { type Channel, type ChannelModel, type ConfirmChannel } from 'amqplib';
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
 *
 * Consuming uses a second channel with manual acknowledgement. Handlers are
 * registered once and re-attached after every reconnect, so a broker outage
 * delays consumption and loses nothing: the messages wait in durable queues.
 */
export type Verdict = 'ack' | 'dead-letter';
export type MessageHandler = (content: Buffer) => Promise<Verdict>;

export class Broker {
  private connection?: ChannelModel;
  private channel?: ConfirmChannel;
  private consumeChannel?: Channel;
  private readonly handlers = new Map<string, MessageHandler>();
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
      const consumeChannel = await connection.createChannel();
      consumeChannel.on('error', () => undefined);
      await consumeChannel.prefetch(10);
      this.connection = connection;
      this.channel = channel;
      this.consumeChannel = consumeChannel;
      for (const [queue, handler] of this.handlers) await this.attach(queue, handler);
      this.log.info('connected to broker');
    } catch (err) {
      this.handleDrop(`connect failed: ${errorCode(err)}`);
    }
  }

  private handleDrop(reason: string): void {
    this.channel = undefined;
    this.consumeChannel = undefined;
    this.connection = undefined;
    if (this.stopped) return;
    this.log.warn('broker unavailable, will retry', { detail: reason });
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => void this.connect(), this.reconnectDelayMs);
    this.reconnectTimer.unref?.();
  }

  /** Registers a handler for `queue`; attaches now if connected, and after every reconnect. */
  async consume(queue: string, handler: MessageHandler): Promise<void> {
    this.handlers.set(queue, handler);
    if (this.consumeChannel) await this.attach(queue, handler);
  }

  private async attach(queue: string, handler: MessageHandler): Promise<void> {
    const ch = this.consumeChannel!;
    await ch.consume(
      queue,
      (msg) => {
        if (!msg) return;
        handler(msg.content).then(
          // 'dead-letter' is a nack without requeue: the queue's DLX takes it (FR-080).
          (verdict) => (verdict === 'ack' ? ch.ack(msg) : ch.nack(msg, false, false)),
          // A handler that throws has not decided; the message goes back to wait.
          () => ch.nack(msg, false, true),
        ).catch(() => undefined); // channel closed under us; redelivery follows
      },
      { noAck: false },
    );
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
      await this.consumeChannel?.close();
      await this.channel?.close();
      await this.connection?.close();
    } catch {
      // Closing a broken connection is not an error worth reporting.
    }
    this.channel = undefined;
    this.consumeChannel = undefined;
    this.connection = undefined;
  }
}
