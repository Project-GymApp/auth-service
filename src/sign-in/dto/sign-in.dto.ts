import { IsIn, IsOptional, IsString, Length } from 'class-validator';

export class SignInDto {
  @IsString() @Length(1, 100) tenantSlug!: string;
  @IsString() @Length(1, 320) email!: string;
  @IsString() @Length(1, 4096) password!: string;
  /** 013: which profile to sign in as; needed only by a person who holds both. */
  @IsOptional() @IsIn(['STAFF', 'CLIENT']) profile?: 'STAFF' | 'CLIENT';
}
