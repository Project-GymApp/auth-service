import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { decodeJwt, decodeProtectedHeader, jwtVerify } from 'jose';
import type { AppConfig } from '../config/app-config';
import { ServiceTokens } from '../crypto/service-tokens.service';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { Logger, errorCode } from '../observability/logging';
import { ClientRegistry } from './client-registry.service';
import { GRANTS } from './grants';
import { ClientAssertion } from './entities/client-assertion.entity';

export const ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
const MAX_ASSERTION_LIFETIME_S = 60;
const CLOCK_SKEW_S = 30;

interface TokenAnswer {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

const refuse = (status: number, error: string): TokenAnswer => ({ status, body: { error } });

@Injectable()
export class TokenService {
  private readonly log = new Logger('service-credentials');
  private readonly endpoint: string;

  constructor(
    private readonly db: TenantTransaction,
    private readonly registry: ClientRegistry,
    private readonly tokens: ServiceTokens,
    config: ConfigService<AppConfig, true>,
  ) {
    this.endpoint = config.get('AUTH_TOKEN_ENDPOINT_URL', { infer: true });
  }

  async issue(form: Record<string, unknown>): Promise<TokenAnswer> {
    const field = (name: string) => (typeof form[name] === 'string' ? (form[name] as string) : undefined);
    if (field('grant_type') !== 'client_credentials') {
      return refuse(400, field('grant_type') ? 'unsupported_grant_type' : 'invalid_request');
    }
    const assertion = field('client_assertion');
    const audience = field('audience');
    if (field('client_assertion_type') !== ASSERTION_TYPE || !assertion || !audience) return refuse(400, 'invalid_request');

    const client = await this.authenticate(assertion);
    if (!client) return refuse(401, 'invalid_client');

    let fresh: boolean;
    try {
      fresh = await this.firstUse(client.id, client.jti, client.exp);
    } catch (err) {
      this.log.warn('token refused: replay store unavailable', { failureClass: errorCode(err) });
      return refuse(503, 'temporarily_unavailable');
    }
    if (!fresh) return this.refused(client.id, 401, 'invalid_client', 'assertion replayed');

    const grant = GRANTS.find((g) => g.client === client.id && g.audience === audience);
    const asked = field('scope')?.split(' ').filter(Boolean);
    const requested = asked?.length ? asked : (grant?.scopes ?? []);
    if (!grant || !requested.length || !requested.every((s) => grant.scopes.includes(s))) {
      return this.refused(client.id, 403, 'invalid_scope', `outside C21 for ${audience}`);
    }

    const { token, expiresIn } = await this.tokens.issue(client.id, audience, requested);
    this.log.info('service token issued', { outcome: 'issued', detail: `${client.id} -> ${audience}` });
    return { status: 200, body: { access_token: token, token_type: 'Bearer', expires_in: expiresIn, scope: requested.join(' ') } };
  }

  private async authenticate(assertion: string): Promise<{ id: string; jti: string; exp: number } | undefined> {
    let kid: string | undefined;
    let claimed: string | undefined;
    try {
      kid = decodeProtectedHeader(assertion).kid;
      claimed = decodeJwt(assertion).iss;
    } catch {
      return undefined;
    }
    const key = kid && claimed ? this.registry.key(claimed, kid) : undefined;
    if (!key || !claimed) return this.unknown('unknown client or key');
    try {
      const { payload } = await jwtVerify(assertion, key, {
        algorithms: ['RS256'],
        issuer: claimed,
        subject: claimed,
        audience: this.endpoint,
        clockTolerance: CLOCK_SKEW_S,
        requiredClaims: ['iat', 'exp', 'jti'],
      });
      if (payload.exp! - payload.iat! > MAX_ASSERTION_LIFETIME_S) return this.unknown('assertion lifetime over 60 s', claimed);
      if (payload.jti!.length > 128) return this.unknown('jti too long', claimed);
      return { id: claimed, jti: payload.jti!, exp: payload.exp! };
    } catch (err) {
      return this.unknown(`assertion invalid: ${errorCode(err)}`, claimed);
    }
  }

  private firstUse(client: string, jti: string, exp: number): Promise<boolean> {
    return this.db.system(async (em) => {
      await em.createQueryBuilder().delete().from(ClientAssertion).where('expires_at < now()').execute();
      const { raw } = await em
        .createQueryBuilder()
        .insert()
        .into(ClientAssertion)
        .values({ jti: `${client}:${jti}`, clientId: client, expiresAt: new Date((exp + CLOCK_SKEW_S) * 1000) })
        .orIgnore()
        .returning('jti')
        .execute();
      return (raw as unknown[]).length === 1;
    });
  }

  private unknown(reason: string, client?: string): undefined {
    this.log.info('token refused', { outcome: 'invalid_client', detail: client ? `${client}: ${reason}` : reason });
    return undefined;
  }

  private refused(client: string, status: number, error: string, reason: string): TokenAnswer {
    this.log.info('token refused', { outcome: error, detail: `${client}: ${reason}` });
    return refuse(status, error);
  }
}
