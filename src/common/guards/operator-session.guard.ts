import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { OperatorTokens } from '../../crypto/operator-token.service';
import { ApiError } from '../errors/api-error';
import type { OperatorRequest } from '../interfaces/operator-request.interface';
import { OPERATOR_HEADER } from './operator.guard';

@Injectable()
export class OperatorSessionGuard implements CanActivate {
  constructor(private readonly tokens: OperatorTokens) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<OperatorRequest>();
    const match = /^Bearer ([A-Za-z0-9._-]+)$/.exec(req.header('authorization') ?? '');
    if (!match || req.header(OPERATOR_HEADER) !== undefined) throw ApiError.unauthorized();
    try {
      req.operator = await this.tokens.verify(match[1]);
    } catch {
      throw ApiError.unauthorized();
    }
    return true;
  }
}
