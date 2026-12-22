import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity('staff_permissions')
export class StaffPermission {
  @PrimaryColumn('uuid', { default: () => 'gen_random_uuid()' }) id!: string;
  @Column('uuid') tenantId!: string;
  @Column('uuid') staffId!: string;
  @Column('uuid') permissionId!: string;
  @Column('timestamptz', { default: () => 'now()' }) assignedAt!: Date;
  @Column('timestamptz', { nullable: true }) removedAt!: Date | null;
}
