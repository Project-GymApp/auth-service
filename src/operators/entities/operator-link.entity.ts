import { Column, Entity, PrimaryColumn } from 'typeorm';

/** `operator_links` (migration 015): an emailed link, stored only as its SHA-256. At most one of each kind is live. */
@Entity('operator_links')
export class OperatorLink {
  @PrimaryColumn('uuid') id!: string;
  @Column('uuid') operatorId!: string;
  @Column('varchar', { length: 10 }) kind!: 'INVITATION' | 'RECOVERY';
  @Column('char', { length: 64 }) secretHash!: string;
  /** INVITATION only: the phone key it offers, sealed with this row's id. */
  @Column('bytea', { nullable: true }) totpSecret!: Buffer | null;
  @Column('timestamptz') expiresAt!: Date;
  @Column('timestamptz', { nullable: true }) usedAt!: Date | null;
  @Column('timestamptz', { nullable: true }) retiredAt!: Date | null;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
}
