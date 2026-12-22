import { Column, Entity, PrimaryColumn } from 'typeorm';
import type { OperatorState } from '../interfaces/operator-state.interface';

@Entity('operators')
export class Operator {
  @PrimaryColumn('uuid', { default: () => 'gen_random_uuid()' }) id!: string;
  @Column('varchar', { length: 120 }) name!: string;
  @Column('varchar', { length: 254 }) email!: string;
  @Column('varchar', { length: 254 }) emailKey!: string;
  @Column('varchar', { length: 11 }) state!: OperatorState;
  @Column('text', { nullable: true }) passwordHash!: string | null;
  @Column('bytea', { nullable: true }) totpSecret!: Buffer | null;
  @Column('bigint', { nullable: true }) totpLastStep!: string | null;
  @Column('int', { default: 0 }) failedAttempts!: number;
  @Column('timestamptz', { nullable: true }) lockedUntil!: Date | null;
  @Column('uuid', { nullable: true }) invitedBy!: string | null;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
  @Column('timestamptz', { default: () => 'now()' }) updatedAt!: Date;
}
