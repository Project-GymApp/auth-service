import { IsUUID } from 'class-validator';

export class ClientDeactivatedPayloadDto {
  @IsUUID('loose') clientId!: string;
}
