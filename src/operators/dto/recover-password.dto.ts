import { IsString, Length, MaxLength } from 'class-validator';

export class RecoverPasswordDto {
  @IsString() @Length(1, 200) link!: string;
  // Upper bound here only caps the request; the policy bound is checked in the service.
  @IsString() @MaxLength(4096) password!: string;
}
