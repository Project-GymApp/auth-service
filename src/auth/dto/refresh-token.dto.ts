import { IsString, Length } from 'class-validator';

/** Renewal and sign-out. */
export class RefreshTokenDto {
  @IsString() @Length(1, 200) refreshToken!: string;
}
