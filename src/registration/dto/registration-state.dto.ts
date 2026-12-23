import { IsString, Length } from 'class-validator';

export class RegistrationStateDto {
  @IsString() @Length(1, 100) tenantSlug!: string;
  @IsString() @Length(1, 200) capability!: string;
}
