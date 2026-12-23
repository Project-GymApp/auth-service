import { IsOptional, IsString, MaxLength } from 'class-validator';
import { RegistrationStateDto } from './registration-state.dto';

export class ConfirmRegistrationDto extends RegistrationStateDto {
  @IsOptional() @IsString() @MaxLength(4096) secret?: string;
}
