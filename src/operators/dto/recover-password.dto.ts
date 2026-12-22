import { IsString, Length, MaxLength } from 'class-validator';

export class RecoverPasswordDto {
  @IsString() @Length(1, 200) link!: string;
  @IsString() @MaxLength(4096) password!: string;
}
