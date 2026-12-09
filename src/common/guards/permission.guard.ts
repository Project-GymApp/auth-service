import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  SetMetadata,
  UseGuards,
  applyDecorators,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiError } from '../errors/api-error';
import { SessionGuard } from './session.guard';
import type { AuthenticatedRequest } from '../interfaces/authenticated-request.interface';

/**
 * `@RequiresPermission(code)` - a session, and `code` among its `perms`. Checked on this service's own authority: the claim is the
 * verified token's, resolved at issuance.
 *
 * One decorator applies both guards, so a route cannot carry the permission
 * check without the session check. A route with the guard but no code is
 * refused rather than allowed.
 */
const PERMISSION = 'virtue:permission';

export function RequiresPermission(code: string): MethodDecorator & ClassDecorator {
  return applyDecorators(SetMetadata(PERMISSION, code), UseGuards(SessionGuard, PermissionGuard));
}

/** Any session will do: catalog read, self-service change. */
export function RequiresSession(): MethodDecorator & ClassDecorator {
  return applyDecorators(UseGuards(SessionGuard));
}

@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const code = this.reflector.getAllAndOverride<string | undefined>(PERMISSION, [
      context.getHandler(),
      context.getClass(),
    ]);
    const req = context.switchToHttp().getRequest<Partial<AuthenticatedRequest>>();
    if (!code || !req.auth) throw ApiError.forbidden();
    if (!req.auth.perms.includes(code)) throw ApiError.forbidden();
    return true;
  }
}
