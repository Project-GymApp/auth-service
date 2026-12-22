import { Column, Entity, PrimaryColumn } from 'typeorm';
import type { MessageType } from '../interfaces/message-type.interface';

@Entity('delivery_outbox')
export class DeliveryOutbox {
  @PrimaryColumn('uuid') id!: string;
  @Column('uuid', { nullable: true }) tenantId!: string | null;
  @Column('varchar', { length: 30 }) messageType!: MessageType;
  @Column('bytea') ciphertext!: Buffer;
  @Column('bytea') iv!: Buffer;
  @Column('bytea') authTag!: Buffer;
  @Column('timestamptz') notAfter!: Date;
  @Column('timestamptz') occurredAt!: Date;
  @Column('int', { default: 0 }) attempts!: number;
}
