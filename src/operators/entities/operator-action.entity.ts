import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity('operator_actions')
export class OperatorAction {
  @PrimaryColumn('uuid') id!: string;
  @Column('uuid') operatorId!: string;
  @Column('varchar', { length: 16 }) kind!: 'INVITED' | 'RESTARTED' | 'DEACTIVATED' | 'ACCESS_SET' | 'PASSWORD_CHANGED';
  @Column('uuid', { nullable: true }) actorOperatorId!: string | null;
  @Column('timestamptz', { default: () => 'now()' }) occurredAt!: Date;
}
