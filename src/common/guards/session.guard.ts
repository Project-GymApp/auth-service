import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { SessionTokens } from '../../crypto/session-token.service';
import { ApiError } from '../error.filter';
import { setContextTenant } from '../../observability/correlation';

/**
 * The session guard (001 tokens.md, *What services must do*; isolation-pattern
 * piece 4).
 *
 * The tenant comes from the verified token's `tenant` claim and nowhere else -
 * never a body, path or header. A token without one is refused; this service
 * never guesses which tenant was meant.
 */
export interface Session {
  readonly tenantId: string;
  readonly userId: string;
  readonly staffId: string;
  readonly perms: readonly string[];
}

export type AuthenticatedRequest = Request & { auth: Session };

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private readonly tokens: SessionTokens) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request & { auth?: Session }>();
    const match = /^Bearer ([A-Za-z0-9._-]+)$/.exec(req.header('authorization') ?? '');
    if (!match) throw ApiError.unauthorized();

    let verified;
    try {
      verified = await this.tokens.verify(match[1]);
    } catch {
      throw ApiError.unauthorized();
    }
    const { tenantId, userId, staffId, perms } = verified;
    req.auth = { tenantId, userId, staffId, perms };
    setContextTenant(tenantId);
    return true;
  }
}
