import { Column, Entity, PrimaryColumn } from 'typeorm';

/** `operator_actions` (migration 015): what was done to an operator's access, and by whom. Never updated. */
@Entity('operator_actions')
export class OperatorAction {
  @PrimaryColumn('uuid') id!: string;
  /** Whom it was done to. */
  @Column('uuid') operatorId!: string;
  @Column('varchar', { length: 16 }) kind!: 'INVITED' | 'RESTARTED' | 'DEACTIVATED' | 'ACCESS_SET' | 'PASSWORD_CHANGED';
  /** Null: from the server. */
  @Column('uuid', { nullable: true }) actorOperatorId!: string | null;
  @Column('timestamptz', { default: () => 'now()' }) occurredAt!: Date;
}
