import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity('secret_capabilities')
export class SecretCapability {
  @PrimaryColumn('uuid', { default: () => 'gen_random_uuid()' }) id!: string;
  @Column('uuid') tenantId!: string;
  @Column('uuid') credentialId!: string;
  @Column('varchar', { length: 12 }) occasion!: 'ACTIVATION' | 'RECOVERY' | 'EMAIL_CHANGE';
  @Column('bytea', { nullable: true }) pendingEmail!: Buffer | null;
  @Column('bytea') tokenHash!: Buffer;
  @Column('timestamptz', { default: () => 'now()' }) issuedAt!: Date;
  @Column('timestamptz') expiresAt!: Date;
  @Column('timestamptz', { nullable: true }) retiredAt!: Date | null;
  @Column('varchar', { length: 10, nullable: true }) retiredReason!: 'USED' | 'SUPERSEDED' | null;
}
