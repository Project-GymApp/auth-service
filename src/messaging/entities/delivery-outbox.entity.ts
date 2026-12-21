import { Column, Entity, PrimaryColumn } from 'typeorm';
import type { MessageType } from '../interfaces/message-type.interface';

/** `delivery_outbox` (migration 005): a delivery request sealed with AES-GCM; deleted once published or past `notAfter`. */
@Entity('delivery_outbox')
export class DeliveryOutbox {
  @PrimaryColumn('uuid') id!: string;
  /** Null only for a message to one of Virtue's operators (015). */
  @Column('uuid', { nullable: true }) tenantId!: string | null;
  @Column('varchar', { length: 30 }) messageType!: MessageType;
  @Column('bytea') ciphertext!: Buffer;
  @Column('bytea') iv!: Buffer;
  @Column('bytea') authTag!: Buffer;
  @Column('timestamptz') notAfter!: Date;
  @Column('timestamptz') occurredAt!: Date;
  @Column('int', { default: 0 }) attempts!: number;
}
