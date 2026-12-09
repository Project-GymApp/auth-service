import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { SessionTokens } from '../../crypto/session-token.service';
import { ApiError } from '../errors/api-error';
import type { Session } from '../interfaces/session.interface';
import { setContextTenant } from '../../observability/correlation';

/**
 * The tenant comes from the verified token's `tenant` claim and nowhere else -
 * never a body, path or header. A token without one is refused; this service
 * never guesses which tenant was meant.
 */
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
