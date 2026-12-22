import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity('operator_links')
export class OperatorLink {
  @PrimaryColumn('uuid') id!: string;
  @Column('uuid') operatorId!: string;
  @Column('varchar', { length: 10 }) kind!: 'INVITATION' | 'RECOVERY';
  @Column('char', { length: 64 }) secretHash!: string;
  @Column('bytea', { nullable: true }) totpSecret!: Buffer | null;
  @Column('timestamptz') expiresAt!: Date;
  @Column('timestamptz', { nullable: true }) usedAt!: Date | null;
  @Column('timestamptz', { nullable: true }) retiredAt!: Date | null;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
}
