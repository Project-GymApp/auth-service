import { IsString, Length, MaxLength } from 'class-validator';

export class ChangePasswordDto {
  @IsString() @Length(1, 4096) currentPassword!: string;
  // The policy bound is checked in the service; this only caps the request.
  @IsString() @MaxLength(4096) newPassword!: string;
}
