import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { ApiError } from '../api/error.filter';

/**
 * The operator guard (FR-061, 002 R-005). Mounted only on port 9083.
 *
 * A static credential in `X-Operator-Credential`, compared in constant time.
 * A request carrying ANY `Authorization` header is refused whatever it holds:
 * no staff session - not even an owner's with every permission - reaches
 * provisioning.
 */
export const OPERATOR_HEADER = 'x-operator-credential';
export const OPERATOR_CREDENTIAL = Symbol('OPERATOR_CREDENTIAL');

@Injectable()
export class OperatorGuard implements CanActivate {
  private readonly expected: Buffer;

  constructor(@Inject(OPERATOR_CREDENTIAL) credential: string) {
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
