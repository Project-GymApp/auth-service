import { IsBoolean, IsString, IsUUID, ValidateIf } from 'class-validator';

/**
 * People's resolve-login answer. `found: false` is an answer and carries nothing else that is read;
 * `found: true` names the user, and the staff profile and its status, each of
 * which is present but may be null.
 */
export class LoginIdentityDto {
  @IsBoolean() found!: boolean;
  @ValidateIf((o: LoginIdentityDto) => o.found === true) @IsUUID('loose') userId?: string;
  @ValidateIf((o: LoginIdentityDto) => o.found === true && o.staffId !== null) @IsUUID('loose') staffId?: string | null;
  @ValidateIf((o: LoginIdentityDto) => o.found === true && o.staffStatus !== null) @IsString() staffStatus?: string | null;
  // 013: the client profile. Absent from an older People reads as "none".
  @ValidateIf((o: LoginIdentityDto) => o.found === true && o.clientId != null) @IsUUID('loose') clientId?: string | null;
  @ValidateIf((o: LoginIdentityDto) => o.found === true && o.clientStatus != null) @IsString() clientStatus?: string | null;
}
