import { IsBoolean, IsString, IsUUID, ValidateIf } from 'class-validator';

export class LoginIdentityDto {
  @IsBoolean() found!: boolean;
  @ValidateIf((o: LoginIdentityDto) => o.found === true) @IsUUID('loose') userId?: string;
  @ValidateIf((o: LoginIdentityDto) => o.found === true && o.staffId !== null) @IsUUID('loose') staffId?: string | null;
  @ValidateIf((o: LoginIdentityDto) => o.found === true && o.staffStatus !== null) @IsString() staffStatus?: string | null;
  @ValidateIf((o: LoginIdentityDto) => o.found === true && o.clientId != null) @IsUUID('loose') clientId?: string | null;
  @ValidateIf((o: LoginIdentityDto) => o.found === true && o.clientStatus != null) @IsString() clientStatus?: string | null;
}
