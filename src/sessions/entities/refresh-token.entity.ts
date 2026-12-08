import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * `refresh_tokens` (migration 004): the SHA-256 of a refresh token, 32 bytes, never
 * the token. Named `RefreshTokenRecord` so the token itself keeps `RefreshToken`.
 */
@Entity('refresh_tokens')
export class RefreshTokenRecord {
  @PrimaryColumn('uuid', { default: () => 'gen_random_uuid()' }) id!: string;
  @Column('uuid') tenantId!: string;
  @Column('uuid') staffId!: string;
  @Column('bytea') tokenHash!: Buffer;
  @Column('timestamptz', { default: () => 'now()' }) issuedAt!: Date;
  @Column('timestamptz') expiresAt!: Date;
  @Column('timestamptz', { nullable: true }) revokedAt!: Date | null;
  @Column('varchar', { length: 20, nullable: true })
  revokedReason!: 'ROTATED' | 'SIGNED_OUT' | 'SECRET_SET' | 'STAFF_DEACTIVATED' | 'TENANT_SUSPENDED' | null;
}
