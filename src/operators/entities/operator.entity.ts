import { Column, Entity, PrimaryColumn } from 'typeorm';
import type { OperatorState } from '../interfaces/operator-state.interface';

/** `operators` (migration 015): a person of Virtue who may enter the console. Belongs to no gym. */
@Entity('operators')
export class Operator {
  @PrimaryColumn('uuid', { default: () => 'gen_random_uuid()' }) id!: string;
  @Column('varchar', { length: 120 }) name!: string;
  @Column('varchar', { length: 254 }) email!: string;
  /** `lower(trim(email))`: what makes an address one operator's. */
  @Column('varchar', { length: 254 }) emailKey!: string;
  @Column('varchar', { length: 11 }) state!: OperatorState;
  /** Null unless ACTIVE, like `totpSecret`. */
  @Column('text', { nullable: true }) passwordHash!: string | null;
  /** The phone's key, sealed with the operator's id as associated data. */
  @Column('bytea', { nullable: true }) totpSecret!: Buffer | null;
  /** Last 30-second step accepted. PostgreSQL's bigint arrives as text. */
  @Column('bigint', { nullable: true }) totpLastStep!: string | null;
  @Column('int', { default: 0 }) failedAttempts!: number;
  @Column('timestamptz', { nullable: true }) lockedUntil!: Date | null;
  /** Null: created from the server. */
  @Column('uuid', { nullable: true }) invitedBy!: string | null;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
  @Column('timestamptz', { default: () => 'now()' }) updatedAt!: Date;
}
