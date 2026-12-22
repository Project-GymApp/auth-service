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

const PERMISSION = 'virtue:permission';

export function RequiresPermission(code: string): MethodDecorator & ClassDecorator {
  return applyDecorators(SetMetadata(PERMISSION, code), UseGuards(SessionGuard, PermissionGuard));
}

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
