import { GRANTS } from '../service-credentials/grants';
import type { ServiceTokens } from './service-tokens.service';

const RENEW_BEFORE_MS = 60_000;

export class OutboundCredentials {
  private readonly cache = new Map<string, { token: string; renewAt: number }>();

  constructor(
    private readonly tokens: ServiceTokens,
    private readonly now: () => number = Date.now,
  ) {}

  async bearer(audience: string): Promise<string> {
    const cached = this.cache.get(audience);
    if (cached && this.now() < cached.renewAt) return cached.token;
    const grant = GRANTS.find((g) => g.client === 'auth' && g.audience === audience);
    if (!grant) throw new Error(`C21 gives auth nothing at ${audience}`);
    const { token, expiresIn } = await this.tokens.issue('auth', audience, grant.scopes);
    this.cache.set(audience, { token, renewAt: this.now() + expiresIn * 1000 - RENEW_BEFORE_MS });
    return token;
  }
}
