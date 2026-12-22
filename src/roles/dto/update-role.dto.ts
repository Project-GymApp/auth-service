import { IsOptional, IsString, Length, MaxLength, ValidateIf } from 'class-validator';
import { Trim } from '../../common/validation';

export class UpdateRoleDto {
  @ValidateIf((o: UpdateRoleDto) => o.name !== undefined) @Trim() @IsString() @Length(1, 100) name?: string;
  @IsOptional() @IsString() @MaxLength(1000) description?: string | null;
}
