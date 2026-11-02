import { ArrayMaxSize, IsArray, IsOptional, IsString, Length, MaxLength } from 'class-validator';
import { Trim } from '../../common/validation';

export class CreateRoleDto {
  @Trim() @IsString() @Length(1, 100) name!: string;
  // IsOptional admits null as well as absent: null means no description.
  @IsOptional() @IsString() @MaxLength(1000) description?: string | null;
  @IsArray() @ArrayMaxSize(200) @IsString({ each: true }) @MaxLength(100, { each: true }) permissions!: string[];
}
