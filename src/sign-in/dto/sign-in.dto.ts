import { IsIn, IsOptional, IsString, Length } from 'class-validator';

export class SignInDto {
  @IsString() @Length(1, 100) tenantSlug!: string;
  @IsString() @Length(1, 320) email!: string;
  @IsString() @Length(1, 4096) password!: string;
  @IsOptional() @IsIn(['STAFF', 'CLIENT']) profile?: 'STAFF' | 'CLIENT';
}
