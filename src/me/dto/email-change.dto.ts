import { IsEmail, MaxLength } from 'class-validator';

export class EmailChangeDto {
  @IsEmail() @MaxLength(320) newEmail!: string;
}
