import type { EntityManager } from 'typeorm';
import type { TenantTransaction } from '../../database/tenant-transaction.service';
import { contextFrom, runWithContext, setContextTenant } from '../../observability/correlation';
import { Logger, errorCode } from '../../observability/logging';
import { parseAs } from '../../common/validation/parse-as';
import type { Broker } from '../broker.service';
import type { Consumed } from '../interfaces/consumed.interface';
import type { ConsumerOptions } from '../interfaces/consumer-options.interface';
import type { Verdict } from '../interfaces/verdict.interface';
import { EnvelopeDto } from '../dto/envelope.dto';

export class Consumer<P> {
  private readonly log: Logger;

  constructor(
    private readonly broker: Broker,
    private readonly db: TenantTransaction,
    readonly queue: string,
    private readonly readPayload: (payload: Record<string, unknown>) => P,
    private readonly handler: (em: EntityManager, event: Consumed<P>) => Promise<void>,
    private readonly options: ConsumerOptions = { attempts: 3, retryDelayMs: 1000 },
  ) {
    this.log = new Logger(`consumer ${queue}`);
  }

  start(): Promise<void> {
    return this.broker.consume(this.queue, (content) => this.handle(content));
  }

  async handle(content: Buffer): Promise<Verdict> {
    let raw: unknown;
    try {
      raw = JSON.parse(content.toString('utf8'));
    } catch {
      return this.deadLetter('not JSON');
    }
    const env = attempt(() => parseAs(EnvelopeDto, raw));
    if (!env) return this.deadLetter('no resolvable tenant or malformed envelope');
    const payload = attempt(() => this.readPayload(env.payload));
    if (payload === undefined) return this.deadLetter('malformed payload', env.tenantId, env.eventType);

    const event: Consumed<P> = {
      eventId: env.eventId,
      eventType: env.eventType,
      tenantId: env.tenantId.toLowerCase(),
      occurredAt: new Date(env.occurredAt),
      payload,
    };

    return runWithContext(contextFrom(env.traceparent), async () => {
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

function attempt<T>(parse: () => T): T | undefined {
  try {
    return parse();
  } catch {
    return undefined;
  }
}
