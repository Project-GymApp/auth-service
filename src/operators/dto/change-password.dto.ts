import { IsString, Length, MaxLength } from 'class-validator';

export class ChangePasswordDto {
  @IsString() @Length(1, 4096) currentPassword!: string;
  @IsString() @MaxLength(4096) newPassword!: string;
}
