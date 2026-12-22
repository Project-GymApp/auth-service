import { IsNotEmpty, IsString, IsUUID } from 'class-validator';

export class TenantIdentityDto {
  @IsUUID('loose') tenantId!: string;
  @IsString() @IsNotEmpty() name!: string;
  @IsString() slug!: string;
}
