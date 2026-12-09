import amqplib, { type Channel, type ChannelModel } from 'amqplib';
import type { Client } from 'pg';
import { Sensitive } from '../../src/common/sensitive/sensitive';

/**
 * The machinery behind the secrets suite: no secret, capability or address
 * ever reaches a log, a stored row or a message it should not.
 *
 * Records every sensitive value a scenario introduces - passwords,
 * capabilities, refresh tokens, email addresses - then searches everywhere
 * this service could plausibly have put one: log lines, the metrics
 * exposition, both outboxes, every message published to the broker, and every
 * outbound HTTP body. Failure paths are the ones that matter most; keeping a
 * failed payload "to look at" feels responsible and is exactly the leak.
 */
export class SecretsHarness {
  private readonly secrets = new Set<string>();
  private readonly captured: Array<{ where: string; text: string }> = [];
  private restore: Array<() => void> = [];
  private conn?: ChannelModel;
  private channel?: Channel;

  /** Register values that must not appear anywhere afterwards. */
  watch(...values: Array<string | Sensitive | undefined>): void {
    for (const v of values) {
      const raw = v instanceof Sensitive ? v.reveal() : v;
      // Short values would false-positive against unrelated text.
      if (raw && raw.length >= 8) this.secrets.add(raw);
    }
  }

  /** stdout, stderr and console - a logger serialising a body is the classic leak. */
  captureOutput(): void {
    const hook = (stream: NodeJS.WriteStream, where: string) => {
      const original = stream.write.bind(stream);
      stream.write = ((chunk: unknown, ...rest: unknown[]) => {
        this.captured.push({ where, text: String(chunk) });
        return (original as (...a: unknown[]) => boolean)(chunk, ...rest);
      }) as typeof stream.write;
      this.restore.push(() => {
        stream.write = original;
      });
    };
    hook(process.stdout, 'stdout');
    hook(process.stderr, 'stderr');

    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      const original = console[level];
      console[level] = (...args: unknown[]) => {
        this.captured.push({ where: `console.${level}`, text: args.map(stringify).join(' ') });
        original(...args);
      };
      this.restore.push(() => {
        console[level] = original;
      });
    }
  }

  stopCapturing(): void {
    for (const undo of this.restore) undo();
    this.restore = [];
  }

  /** Anything else the service emitted: a metrics scrape, an outbound body, a response. */
  record(where: string, ...blobs: unknown[]): void {
    for (const b of blobs) this.captured.push({ where, text: stringify(b) });
  }

  /** Every row of both outboxes, every column, as text. Ciphertext is fine; plaintext is not. */
  async captureDatabase(owner: Client): Promise<void> {
    for (const table of ['outbox', 'delivery_outbox']) {
      const { rows } = await owner.query(`SELECT * FROM ${table}`);
      for (const row of rows) this.record(`table ${table}`, rowText(row));
    }
  }

  /**
   * After the relay drains, the delivery outbox holds nothing for the tenants
   * the scenario touched. Scoped by tenant because a reused
   * test database can hold other runs' rows, sealed under other keys.
   */
  async assertDeliveryOutboxEmpty(owner: Client, where: string, tenantIds: string[]): Promise<void> {
    const { rows } = await owner.query<{ n: string }>('SELECT count(*) AS n FROM delivery_outbox WHERE tenant_id = ANY($1)', [
      tenantIds,
    ]);
    if (Number(rows[0].n) !== 0) {
      throw new Error(`SC-005 violated on the "${where}" path: delivery_outbox still holds ${rows[0].n} row(s) after the relay drained`);
    }
  }

  /** Copies every message published to `auth` and to `notification`/`message.send`. */
  async captureBroker(url: string): Promise<void> {
    this.conn = await amqplib.connect(url);
    this.channel = await this.conn.createChannel();
    const ch = this.channel;
    await ch.assertExchange('auth', 'topic', { durable: true });
    await ch.assertExchange('notification', 'topic', { durable: true });
    const q = await ch.assertQueue('', { exclusive: true });
    await ch.bindQueue(q.queue, 'auth', '#');
    await ch.bindQueue(q.queue, 'notification', 'message.send');
    await ch.consume(q.queue, (m) => {
      if (!m) return;
      this.record(`broker ${m.fields.exchange}/${m.fields.routingKey}`, m.content.toString());
      ch.ack(m);
    });
  }

  async stopBroker(): Promise<void> {
    await this.channel?.close().catch(() => undefined);
    await this.conn?.close().catch(() => undefined);
  }

  /**
   * The control for a scenario: `value` DID reach `where`. A clean result
   * means nothing if the capture never saw the channel at all.
   */
  assertSeenIn(where: string, value: string): void {
    if (!this.captured.some((c) => c.where === where && c.text.includes(value))) {
      throw new Error(`control failed: expected the watched value in "${where}", which captured nothing matching`);
    }
  }

  /**
   * Fails naming each secret's first characters and where it surfaced.
   *
   * A message to `notification`/`message.send` legitimately carries the address
   * and capability: it is the delivery request, read only by Notification. A scenario
   * excludes it by passing `allow`, never by default.
   */
  assertClean(where: string, opts: { allow?: (capturedWhere: string) => boolean } = {}): void {
    const found: string[] = [];
    for (const { where: w, text } of this.captured) {
      if (opts.allow?.(w)) continue;
      for (const s of this.secrets) {
        if (text.includes(s)) found.push(`${s.slice(0, 6)}... in ${w}`);
      }
    }
    if (found.length > 0) {
      throw new Error(
        `FR-004 violated on the "${where}" path - ${found.length} sensitive value(s) escaped:\n` +
          found.join('\n'),
      );
    }
  }
}

function rowText(row: Record<string, unknown>): string {
  return Object.values(row)
    .map((v) => (Buffer.isBuffer(v) ? v.toString('latin1') : stringify(v)))
    .join(' | ');
}

function stringify(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    // Honours toJSON on purpose: that is what a real logger does, and the
    // redacting types are the control under test. Bypassing them would pass a
    // service that leaks.
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}
