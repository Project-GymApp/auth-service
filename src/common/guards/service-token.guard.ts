import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  SetMetadata,
  UseGuards,
  applyDecorators,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { type JWTHeaderParameters, jwtVerify } from 'jose';
import type { Request } from 'express';
import { ISSUER } from '../../crypto/session-token.service';
import { SigningKeys } from '../../crypto/signing-keys.service';
import { ApiError } from '../error.filter';

/**
 * `@RequiresScope(scope)` - a service token (001 C21) issued by this service
 * for audience `auth`, carrying `scope`. Verified locally against the signing
 * keys: typ `svc+jwt`, `token_use: service`, this issuer, RS256 only. Never
 * interchangeable with a staff session, which has neither.
 *
 * No token, a session, another audience or an expired token is 401; a valid
 * token without the scope is 403.
 */
const SCOPE = 'virtue:scope';
export const SERVICE_AUDIENCE = 'auth';

export function RequiresScope(scope: string): MethodDecorator & ClassDecorator {
  return applyDecorators(SetMetadata(SCOPE, scope), UseGuards(ServiceTokenGuard));
}

@Injectable()
export class ServiceTokenGuard implements CanActivate {
  constructor(
    private readonly keys: SigningKeys,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<string | undefined>(SCOPE, [context.getHandler(), context.getClass()]);
    // A route that asks for a service token but names no scope is refused, not allowed.
    if (!required) throw ApiError.forbidden();
    const req = context.switchToHttp().getRequest<Request>();
    const match = /^Bearer ([A-Za-z0-9._-]+)$/.exec(req.header('authorization') ?? '');
    if (!match) throw ApiError.unauthorized();

    let payload;
    try {
      ({ payload } = await jwtVerify(
        match[1],
        (header: JWTHeaderParameters) => {
          if (header.typ !== 'svc+jwt') throw new Error('not a service token');
          const key = header.kid ? this.keys.publicKey(header.kid) : undefined;
          if (!key) throw new Error('unknown signing key');
          return key;
        },
        { algorithms: ['RS256'], issuer: ISSUER, audience: SERVICE_AUDIENCE, clockTolerance: 30 },
      ));
    } catch {
      throw ApiError.unauthorized();
    }
    if (payload.token_use !== 'service') throw ApiError.unauthorized();
    const scopes = typeof payload.scope === 'string' ? payload.scope.split(' ') : [];
    if (!scopes.includes(required)) throw ApiError.forbidden();
    return true;
  }
}
