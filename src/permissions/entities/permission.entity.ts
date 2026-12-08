import { Column, Entity, PrimaryColumn } from 'typeorm';

/** `permissions` (migration 002): the catalog, shared by every tenant; `code` starts with `module.`. */
@Entity('permissions')
export class Permission {
  @PrimaryColumn('uuid', { default: () => 'gen_random_uuid()' }) id!: string;
  @Column('varchar', { length: 100 }) code!: string;
  @Column('varchar', { length: 50 }) module!: string;
  @Column('varchar', { length: 100 }) name!: string;
  @Column('text') description!: string;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
}
