import { IsString, IsUUID } from 'class-validator';

/** Organization's tenant status, by id or by short code. Other fields are ignored. */
export class TenantStatusDto {
  @IsUUID('loose') tenantId!: string;
  @IsString() status!: string;
  @IsString() provisioningState!: string;
}
