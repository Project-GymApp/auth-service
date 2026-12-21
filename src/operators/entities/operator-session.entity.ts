import { Column, Entity, PrimaryColumn } from 'typeorm';

/** `operator_sessions` (migration 015): one entry to the console. Its id is the access token's `sid`. */
@Entity('operator_sessions')
export class OperatorSession {
  @PrimaryColumn('uuid') id!: string;
  @Column('uuid') operatorId!: string;
  @Column('char', { length: 64 }) tokenHash!: string;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
  @Column('timestamptz', { default: () => 'now()' }) lastUsedAt!: Date;
  @Column('timestamptz') endsAt!: Date;
  @Column('timestamptz', { nullable: true }) endedAt!: Date | null;
  @Column('varchar', { length: 16, nullable: true }) endReason!: 'SIGNED_OUT' | 'PASSWORD_CHANGED' | 'RESTARTED' | 'DEACTIVATED' | null;
}
