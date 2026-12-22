import { type ExecutionContext, createParamDecorator } from '@nestjs/common';
import type { OperatorClaims } from '../../crypto/interfaces/operator-claims.interface';
import type { OperatorRequest } from '../interfaces/operator-request.interface';

export const CurrentOperator = createParamDecorator((_: unknown, context: ExecutionContext): OperatorClaims => context.switchToHttp().getRequest<OperatorRequest>().operator);
