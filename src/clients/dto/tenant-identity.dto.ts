import { IsNotEmpty, IsString, IsUUID } from 'class-validator';

/** Organization's tenant identity. Other fields are ignored. */
export class TenantIdentityDto {
  @IsUUID('loose') tenantId!: string;
  @IsString() @IsNotEmpty() name!: string;
  @IsString() slug!: string;
}
