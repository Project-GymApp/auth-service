import { IsString, Length } from 'class-validator';

export class RecoverDto {
  @IsString() @Length(1, 254) email!: string;
}
