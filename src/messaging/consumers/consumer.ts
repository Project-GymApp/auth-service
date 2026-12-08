import { z } from 'zod';
import type { EntityManager } from 'typeorm';
import type { TenantTransaction } from '../../database/tenant-transaction.service';
import { contextFrom, runWithContext, setContextTenant } from '../../observability/correlation';
import { Logger, errorCode } from '../../observability/logging';
import type { Broker } from '../broker.service';
import type { Consumed } from '../interfaces/consumed.interface';
import type { ConsumerOptions } from '../interfaces/consumer-options.interface';
import type { Verdict } from '../interfaces/verdict.interface';

/**
 * The consumer base (research R-011, FR-080).
 *
 * - The envelope is parsed at the trust boundary. A message with no
 *   resolvable tenant, or a payload of the wrong shape, is dead-lettered.
 *   A tenant is never defaulted.
 * - The handler runs in a tenant transaction for the envelope's tenant, so every
 *   read and write is scoped like a request's. The ack follows the commit.
 * - A failing handler is retried a few times in-process, then dead-lettered:
 *   the message is kept in the dead-letter queue, never dropped.
 * - Every handler is a conditional update or a delete, so a redelivery
 *   changes nothing. There is no processed-events table.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const envelope = z
  .object({
    eventId: z.string().min(1),
    eventType: z.string().min(1),
    tenantId: z.string().regex(UUID),
    traceparent: z.string().optional(),
    payload: z.record(z.unknown()),
  })
  .passthrough();

export class Consumer<S extends z.ZodTypeAny> {
  private readonly log: Logger;

  constructor(
    private readonly broker: Broker,
    private readonly db: TenantTransaction,
    readonly queue: string,
    private readonly payloadSchema: S,
    private readonly handler: (em: EntityManager, event: Consumed<z.infer<S>>) => Promise<void>,
    private readonly options: ConsumerOptions = { attempts: 3, retryDelayMs: 1000 },
  ) {
    this.log = new Logger(`consumer ${queue}`);
  }

  start(): Promise<void> {
    return this.broker.consume(this.queue, (content) => this.handle(content));
  }

  /** Decides one message. Never throws. */
  async handle(content: Buffer): Promise<Verdict> {
    let raw: unknown;
    try {
      raw = JSON.parse(content.toString('utf8'));
    } catch {
      return this.deadLetter('not JSON');
    }
    const env = envelope.safeParse(raw);
    if (!env.success) return this.deadLetter('no resolvable tenant or malformed envelope');
    const payload = this.payloadSchema.safeParse(env.data.payload);
    if (!payload.success) return this.deadLetter('malformed payload', env.data.tenantId, env.data.eventType);

    const event: Consumed<z.infer<S>> = {
      eventId: env.data.eventId,
      eventType: env.data.eventType,
      tenantId: env.data.tenantId.toLowerCase(),
      payload: payload.data,
    };

    return runWithContext(contextFrom(env.data.traceparent), async () => {
      setContextTenant(event.tenantId);
      for (let attempt = 1; ; attempt++) {
        try {
          await this.db.run(event.tenantId, (em) => this.handler(em, event));
          return 'ack';
        } catch (err) {
          if (attempt >= this.options.attempts) {
            this.log.error('handler failed, dead-lettering', {
              eventType: event.eventType,
              failureClass: errorCode(err),
              attempt,
            });
            return 'dead-letter';
          }
          this.log.warn('handler failed, retrying', { eventType: event.eventType, failureClass: errorCode(err), attempt });
          await new Promise((r) => setTimeout(r, this.options.retryDelayMs * attempt));
        }
      }
    });
  }

  private deadLetter(reason: string, tenantId?: string, eventType?: string): Verdict {
    this.log.warn('dead-lettering message', { detail: reason, tenantId, eventType });
    return 'dead-letter';
  }
}
