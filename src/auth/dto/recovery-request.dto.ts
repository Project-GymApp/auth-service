import { IsString, Length } from 'class-validator';

export class RecoveryRequestDto {
  @IsString() @Length(1, 100) tenantSlug!: string;
  @IsString() @Length(1, 320) email!: string;
}
