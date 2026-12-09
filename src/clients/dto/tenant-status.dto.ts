import { IsString, IsUUID } from 'class-validator';

/** Organization C7 and C7a. Other fields are ignored. */
export class TenantStatusDto {
  @IsUUID('loose') tenantId!: string;
  @IsString() status!: string;
  @IsString() provisioningState!: string;
}
