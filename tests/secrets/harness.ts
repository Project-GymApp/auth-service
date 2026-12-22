import amqplib, { type Channel, type ChannelModel } from 'amqplib';
import type { Client } from 'pg';
import { Sensitive } from '../../src/common/sensitive/sensitive';

export class SecretsHarness {
  private readonly secrets = new Set<string>();
  private readonly captured: Array<{ where: string; text: string }> = [];
  private restore: Array<() => void> = [];
  private conn?: ChannelModel;
  private channel?: Channel;

  watch(...values: Array<string | Sensitive | undefined>): void {
    for (const v of values) {
      const raw = v instanceof Sensitive ? v.reveal() : v;
      if (raw && raw.length >= 8) this.secrets.add(raw);
    }
  }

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

  record(where: string, ...blobs: unknown[]): void {
    for (const b of blobs) this.captured.push({ where, text: stringify(b) });
  }

  async captureDatabase(owner: Client): Promise<void> {
    for (const table of ['outbox', 'delivery_outbox']) {
      const { rows } = await owner.query(`SELECT * FROM ${table}`);
      for (const row of rows) this.record(`table ${table}`, rowText(row));
    }
  }

  async assertDeliveryOutboxEmpty(owner: Client, where: string, tenantIds: string[]): Promise<void> {
    const { rows } = await owner.query<{ n: string }>('SELECT count(*) AS n FROM delivery_outbox WHERE tenant_id = ANY($1)', [
      tenantIds,
    ]);
    if (Number(rows[0].n) !== 0) {
      throw new Error(`SC-005 violated on the "${where}" path: delivery_outbox still holds ${rows[0].n} row(s) after the relay drained`);
    }
  }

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

  assertSeenIn(where: string, value: string): void {
    if (!this.captured.some((c) => c.where === where && c.text.includes(value))) {
      throw new Error(`control failed: expected the watched value in "${where}", which captured nothing matching`);
    }
  }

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
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}
