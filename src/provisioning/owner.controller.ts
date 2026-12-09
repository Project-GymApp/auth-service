import { isUUID } from 'class-validator';
import { Body, Controller, HttpCode, Param, Put, UseGuards } from '@nestjs/common';
import { ApiError } from '../common/error.filter';
import { OperatorGuard } from '../common/guards/operator.guard';
import { EmailAddress } from '../common/sensitive';
import { ProvisionOwnerDto } from './dto/provision-owner.dto';
import { ProvisioningService } from './provisioning.service';

/**
 * Provisioning step 4 - port 9083 only, behind the operator credential, and
 * refused to any staff session (FR-061). The response names no address and
 * carries no secret (FR-011).
 */
@Controller('operator/v1/tenants')
@UseGuards(OperatorGuard)
export class OwnerController {
  constructor(private readonly provisioning: ProvisioningService) {}

  @Put(':tenantId/owner')
  @HttpCode(200)
  async provision(
    @Param('tenantId') tenantId: string,
    @Body() body: ProvisionOwnerDto,
  ): Promise<{ credentialId: string; roleId: string; activationExpiresAt: string }> {
    if (!isUUID(tenantId, 'loose')) throw ApiError.notFound();
    const result = await this.provisioning.provisionOwner({
      tenantId: tenantId.toLowerCase(),
      staffId: body.staffId.toLowerCase(),
      email: new EmailAddress(body.email),
      displayName: body.displayName,
    });
    return {
      credentialId: result.credentialId,
      roleId: result.roleId,
      activationExpiresAt: result.activationExpiresAt.toISOString(),
    };
  }
}
