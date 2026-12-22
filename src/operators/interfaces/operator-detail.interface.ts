import type { OperatorAction } from '../entities/operator-action.entity';
import type { OperatorAuthor } from './operator-author.interface';
import type { OperatorView } from './operator-view.interface';

export interface OperatorDetail extends OperatorView {
  /** What was done to their access, newest first. */
  readonly actions: readonly { readonly kind: OperatorAction['kind']; readonly actor: OperatorAuthor; readonly occurredAt: Date }[];
}
