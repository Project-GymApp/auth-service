import { isUUID } from 'class-validator';
import { Body, Controller, HttpCode, Param, Put } from '@nestjs/common';
import { ApiError } from '../common/errors/api-error';
import { RequiresScope } from '../common/guards/service-token.guard';
import { EmailAddress } from '../common/sensitive/email-address';
import { ProvisionOwnerDto } from '../provisioning/dto/provision-owner.dto';
import { ProvisioningService } from '../provisioning/provisioning.service';

/**
 * Owner provisioning on a service token: the service-token form of provisioning step 4, so Platform
 * Subscription's self sign-up creates the owner's access without an operator
 * credential. Same logic, same idempotency, no secret accepted or returned.
 * Served on the application port; the scope is the only way in.
 */
@Controller('internal/v1/tenants')
export class OwnerAccessController {
  constructor(private readonly provisioning: ProvisioningService) {}

  @Put(':tenantId/owner')
  @RequiresScope('auth:owner-provision')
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
