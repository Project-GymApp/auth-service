import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity('permissions')
export class Permission {
  @PrimaryColumn('uuid', { default: () => 'gen_random_uuid()' }) id!: string;
  @Column('varchar', { length: 100 }) code!: string;
  @Column('varchar', { length: 50 }) module!: string;
  @Column('varchar', { length: 100 }) name!: string;
  @Column('text') description!: string;
  @Column('timestamptz', { default: () => 'now()' }) createdAt!: Date;
}
