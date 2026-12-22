import { IsBoolean, IsUUID } from 'class-validator';

export class StaffActiveDto {
  @IsUUID('loose') staffId!: string;
  @IsUUID('loose') userId!: string;
  @IsBoolean() active!: boolean;
}
