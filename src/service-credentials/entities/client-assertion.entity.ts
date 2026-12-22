import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity('client_assertions')
export class ClientAssertion {
  @PrimaryColumn('varchar', { length: 200 }) jti!: string;
  @Column('varchar', { length: 100 }) clientId!: string;
  @Column('timestamptz') expiresAt!: Date;
}
