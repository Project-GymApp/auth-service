import { IsString, Length, Matches, MaxLength } from 'class-validator';

export class SetAccessDto {
  @IsString() @Length(1, 200) link!: string;
  // Upper bound here only caps the request; the policy bound is checked in the service.
  @IsString() @MaxLength(4096) password!: string;
  @IsString() @Matches(/^\d{6}$/) code!: string;
}
