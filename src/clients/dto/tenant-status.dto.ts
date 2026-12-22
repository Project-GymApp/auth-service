import { IsString, IsUUID } from 'class-validator';

export class TenantStatusDto {
  @IsUUID('loose') tenantId!: string;
  @IsString() status!: string;
  @IsString() provisioningState!: string;
}
