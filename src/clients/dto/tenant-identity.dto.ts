import { IsNotEmpty, IsString, IsUUID } from 'class-validator';

/** Organization C18. Other fields are ignored. */
export class TenantIdentityDto {
  @IsUUID('loose') tenantId!: string;
  @IsString() @IsNotEmpty() name!: string;
  @IsString() slug!: string;
}
