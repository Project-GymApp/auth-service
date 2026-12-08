import { Column, Entity, PrimaryColumn } from 'typeorm';

/** `roles` (migration 003). A protected role cannot be made INACTIVE, enforced by the table. */
@Entity('roles')
export class Role {
  @PrimaryColumn('uuid', { default: () => 'gen_random_uuid()' }) id!: string;
  @Column('uuid') tenantId!: string;
  @Column('varchar', { length: 100 }) name!: string;
  @Column('text', { nullable: true }) description!: string | null;
  @Column('boolean', { default: false }) protected!: boolean;
  @Column('varchar', { length: 10, default: 'ACTIVE' }) status!: 'ACTIVE' | 'INACTIVE';
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
  @Column('timestamptz', { default: () => 'now()' }) updatedAt!: Date;
}
