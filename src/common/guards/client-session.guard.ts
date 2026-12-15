import { type CanActivate, type ExecutionContext, Injectable, UseGuards, applyDecorators } from '@nestjs/common';
import type { Request } from 'express';
import { SessionTokens } from '../../crypto/session-token.service';
import { setContextTenant } from '../../observability/correlation';
import { ApiError } from '../errors/api-error';
import type { ClientSession } from '../interfaces/client-session.interface';

/**
 * Client sessions (013 R-903). The client comes from the verified token's
 * `client` claim and nowhere else; a token naming `staff` or carrying `perms`
 * is refused, as is a service token. A staff session is refused here exactly
 * as a client session is refused by `SessionGuard`.
 */
@Injectable()
export class ClientSessionGuard implements CanActivate {
  constructor(private readonly tokens: SessionTokens) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request & { client?: ClientSession }>();
    const match = /^Bearer ([A-Za-z0-9._-]+)$/.exec(req.header('authorization') ?? '');
    if (!match) throw ApiError.unauthorized();

    let verified;
    try {
      verified = await this.tokens.verifyClient(match[1]);
    } catch {
      throw ApiError.unauthorized();
    }
    const { tenantId, userId, clientId } = verified;
    req.client = { tenantId, userId, clientId };
    setContextTenant(tenantId);
    return true;
  }
}

/** A client session, and no client named anywhere else in the request. */
export function RequiresClientSession(): MethodDecorator & ClassDecorator {
  return applyDecorators(UseGuards(ClientSessionGuard));
}
