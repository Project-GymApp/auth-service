import type { OperatorAuthor } from './operator-author.interface';
import type { OperatorState } from './operator-state.interface';

export interface OperatorView {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly state: OperatorState;
  readonly invitedBy: OperatorAuthor;
  readonly createdAt: Date;
  readonly lastEnteredAt: Date | null;
}
