import { IsString, Length, MaxLength } from 'class-validator';

export class RedeemSecretDto {
  @IsString() @Length(1, 100) tenantSlug!: string;
  @IsString() @Length(1, 200) capability!: string;
  @IsString() @Length(1, 320) email!: string;
  @IsString() @MaxLength(4096) secret!: string;
}
