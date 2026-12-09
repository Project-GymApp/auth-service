import { IsBoolean, IsUUID } from 'class-validator';

/** People C4. Other fields are ignored. */
export class StaffActiveDto {
  @IsUUID('loose') staffId!: string;
  @IsUUID('loose') userId!: string;
  @IsBoolean() active!: boolean;
}
