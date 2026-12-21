import type { Request } from 'express';
import type { OperatorClaims } from '../../crypto/interfaces/operator-claims.interface';

export type OperatorRequest = Request & { operator: OperatorClaims };
