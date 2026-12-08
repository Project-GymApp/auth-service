import { Column, Entity, PrimaryColumn } from 'typeorm';

/** `credentials` (migration 004): one per staff member; no hash until the secret is set. */
@Entity('credentials')
export class Credential {
  @PrimaryColumn('uuid', { default: () => 'gen_random_uuid()' }) id!: string;
  @Column('uuid') tenantId!: string;
  @Column('uuid') userId!: string;
  @Column('uuid') staffId!: string;
  @Column('varchar', { length: 255, nullable: true }) passwordHash!: string | null;
  @Column('timestamptz', { nullable: true }) lastLoginAt!: Date | null;
  @Column('timestamptz', { nullable: true }) passwordChangedAt!: Date | null;
  @Column('int', { default: 0 }) failedAttempts!: number;
  @Column('timestamptz', { nullable: true }) lockedUntil!: Date | null;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
  @Column('timestamptz', { default: () => 'now()' }) updatedAt!: Date;
}
