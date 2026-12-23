import { IsString, IsUUID, ValidateIf } from 'class-validator';

export class ConfirmedRegistrationDto {
  @IsUUID('loose') userId!: string;
  @IsUUID('loose') clientId!: string;
  @IsString() email!: string;
  @ValidateIf((o: ConfirmedRegistrationDto) => o.planId !== null) @IsUUID('loose') planId!: string | null;
  @ValidateIf((o: ConfirmedRegistrationDto) => o.branchId !== null) @IsUUID('loose') branchId!: string | null;
}
