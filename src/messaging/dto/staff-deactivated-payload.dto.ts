import { IsUUID } from 'class-validator';

export class StaffDeactivatedPayloadDto {
  @IsUUID('loose') staffId!: string;
}
