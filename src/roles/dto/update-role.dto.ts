import { IsOptional, IsString, Length, MaxLength, ValidateIf } from 'class-validator';
import { Trim } from '../../common/validation';

/** Rename and/or describe. At least one field - the controller refuses an empty body. */
export class UpdateRoleDto {
  // Absent keeps the name; null is not a name.
  @ValidateIf((o: UpdateRoleDto) => o.name !== undefined) @Trim() @IsString() @Length(1, 100) name?: string;
  // Absent keeps the description; null clears it.
  @IsOptional() @IsString() @MaxLength(1000) description?: string | null;
}
