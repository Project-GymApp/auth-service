import type { Operator } from '../entities/operator.entity';
import type { OperatorLink } from '../entities/operator-link.entity';

export interface LiveLink {
  readonly link: OperatorLink;
  readonly operator: Operator;
}
