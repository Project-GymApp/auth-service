import { Column, Entity, PrimaryColumn } from 'typeorm';

/** `client_assertions` (migration 006): a client assertion's jti, kept until it expires, so a replay is refused. */
@Entity('client_assertions')
export class ClientAssertion {
  @PrimaryColumn('varchar', { length: 200 }) jti!: string;
  @Column('varchar', { length: 100 }) clientId!: string;
  @Column('timestamptz') expiresAt!: Date;
}
