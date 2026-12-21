import { IsString, Length } from 'class-validator';

export class SessionTokenDto {
  @IsString() @Length(1, 200) sessionToken!: string;
}
