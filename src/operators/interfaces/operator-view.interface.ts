import type { OperatorAuthor } from './operator-author.interface';
import type { OperatorState } from './operator-state.interface';

/** An operator as the others see them: nothing of their password, phone or links. */
export interface OperatorView {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly state: OperatorState;
  readonly invitedBy: OperatorAuthor;
  readonly createdAt: Date;
  /** Null: never entered. */
  readonly lastEnteredAt: Date | null;
}
