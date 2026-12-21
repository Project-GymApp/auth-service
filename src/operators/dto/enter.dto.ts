import { IsString, Length, Matches } from 'class-validator';

export class EnterDto {
  @IsString() @Length(1, 254) email!: string;
  @IsString() @Length(1, 4096) password!: string;
  @IsString() @Matches(/^\d{6}$/) code!: string;
}
