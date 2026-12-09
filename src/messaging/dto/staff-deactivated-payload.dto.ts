import { IsUUID } from 'class-validator';

/** `people.staff.deactivated`. Other fields are ignored. */
export class StaffDeactivatedPayloadDto {
  @IsUUID('loose') staffId!: string;
}
