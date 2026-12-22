import { IsString, Length, MaxLength } from 'class-validator';

export class ChangeSecretDto {
  @IsString() @Length(1, 4096) currentSecret!: string;
  @IsString() @MaxLength(4096) newSecret!: string;
  @IsString() @Length(1, 320) email!: string;
}
