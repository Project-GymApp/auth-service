import { Column, Entity, PrimaryColumn } from 'typeorm';

/** `role_permissions` (migration 003): a permission in a role; removed, never deleted. */
@Entity('role_permissions')
export class RolePermission {
  @PrimaryColumn('uuid', { default: () => 'gen_random_uuid()' }) id!: string;
  @Column('uuid') tenantId!: string;
  @Column('uuid') roleId!: string;
  @Column('uuid') permissionId!: string;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
  @Column('timestamptz', { nullable: true }) removedAt!: Date | null;
}
