import { IsBoolean, IsUUID } from 'class-validator';

/** People's staff-active answer. Other fields are ignored. */
export class StaffActiveDto {
  @IsUUID('loose') staffId!: string;
  @IsUUID('loose') userId!: string;
  @IsBoolean() active!: boolean;
}
