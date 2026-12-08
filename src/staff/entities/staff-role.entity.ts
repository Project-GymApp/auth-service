import { Column, Entity, PrimaryColumn } from 'typeorm';

/** `staff_roles` (migration 003): a role assigned to a staff member; removed, never deleted. */
@Entity('staff_roles')
export class StaffRole {
  @PrimaryColumn('uuid', { default: () => 'gen_random_uuid()' }) id!: string;
  @Column('uuid') tenantId!: string;
  @Column('uuid') staffId!: string;
  @Column('uuid') roleId!: string;
  @Column('timestamptz', { default: () => 'now()' }) assignedAt!: Date;
  @Column('timestamptz', { nullable: true }) removedAt!: Date | null;
}
