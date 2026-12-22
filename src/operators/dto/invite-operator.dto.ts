import { IsEmail, IsString, Length } from 'class-validator';
import { Trim } from '../../common/validation';

export class InviteOperatorDto {
  @Trim() @IsString() @Length(1, 120) name!: string;
  @Trim() @IsString() @IsEmail() @Length(1, 254) email!: string;
}
