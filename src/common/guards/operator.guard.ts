import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import type { AppConfig } from '../../config/app-config';
import { ApiError } from '../error.filter';

/**
 * The operator guard (FR-061, 002 R-005). Mounted only on port 9083.
 *
 * A static credential in `X-Operator-Credential`, compared in constant time.
 * A request carrying ANY `Authorization` header is refused whatever it holds:
 * no staff session - not even an owner's with every permission - reaches
 * provisioning.
 */
export const OPERATOR_HEADER = 'x-operator-credential';

@Injectable()
export class OperatorGuard implements CanActivate {
  private readonly expected: Buffer;

  constructor(config: ConfigService<AppConfig, true>) {
    const credential = config.get('AUTH_OPERATOR_CREDENTIAL', { infer: true });
    if (credential.length < 32) throw new Error('operator credential too short');
    this.expected = digest(credential);
  }

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    if (req.header('authorization') !== undefined) throw ApiError.unauthorized();
    const presented = req.header(OPERATOR_HEADER);
    // Hashing both sides makes the comparison constant-time whatever the length.
    if (!presented || !timingSafeEqual(digest(presented), this.expected)) throw ApiError.unauthorized();
    return true;
  }
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}
