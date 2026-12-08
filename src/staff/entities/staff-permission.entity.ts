import { Column, Entity, PrimaryColumn } from 'typeorm';

/** `staff_permissions` (migration 003): a permission granted directly to a staff member; removed, never deleted. */
@Entity('staff_permissions')
export class StaffPermission {
  @PrimaryColumn('uuid', { default: () => 'gen_random_uuid()' }) id!: string;
  @Column('uuid') tenantId!: string;
  @Column('uuid') staffId!: string;
  @Column('uuid') permissionId!: string;
  @Column('timestamptz', { default: () => 'now()' }) assignedAt!: Date;
  @Column('timestamptz', { nullable: true }) removedAt!: Date | null;
}
