import { IsUUID } from 'class-validator';

/** `people.client.deactivated`: the client whose access ends (013 FR-004). */
export class ClientDeactivatedPayloadDto {
  @IsUUID('loose') clientId!: string;
}
