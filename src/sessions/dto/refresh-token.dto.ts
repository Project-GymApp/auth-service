import { IsString, Length } from 'class-validator';

export class RefreshTokenDto {
  @IsString() @Length(1, 200) refreshToken!: string;
}
