import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity('staff_roles')
export class StaffRole {
  @PrimaryColumn('uuid', { default: () => 'gen_random_uuid()' }) id!: string;
  @Column('uuid') tenantId!: string;
  @Column('uuid') staffId!: string;
  @Column('uuid') roleId!: string;
  @Column('timestamptz', { default: () => 'now()' }) assignedAt!: Date;
  @Column('timestamptz', { nullable: true }) removedAt!: Date | null;
}
