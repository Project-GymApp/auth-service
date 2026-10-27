import { Body, Controller, HttpCode, Param, Put, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { OperatorGuard } from '../../security/operator.guard';
import { Provisioning } from '../../domain/provisioning';
import { EmailAddress } from '../../sensitive';
import { ApiError } from '../error.filter';
import { UUID, parseBody } from '../validation';

/**
 * Provisioning step 4 - port 9083 only, behind the operator credential, and
 * refused to any staff session (FR-061). The response names no address and
 * carries no secret (FR-011).
 */
const body = z
  .object({
    staffId: z.string().regex(UUID),
    email: z.string().min(1).max(320),
    displayName: z.string().trim().min(1).max(200),
  })
  .strict();

@Controller('operator/v1/tenants')
@UseGuards(OperatorGuard)
export class OwnerController {
  constructor(private readonly provisioning: Provisioning) {}

  @Put(':tenantId/owner')
  @HttpCode(200)
  async provision(
    @Param('tenantId') tenantId: string,
    @Body() raw: unknown,
  ): Promise<{ credentialId: string; roleId: string; activationExpiresAt: string }> {
    if (!UUID.test(tenantId)) throw ApiError.notFound();
    const b = parseBody(body, raw);
    const result = await this.provisioning.provisionOwner({
      tenantId: tenantId.toLowerCase(),
      staffId: b.staffId.toLowerCase(),
      email: new EmailAddress(b.email),
      displayName: b.displayName,
    });
    return {
      credentialId: result.credentialId,
      roleId: result.roleId,
      activationExpiresAt: result.activationExpiresAt.toISOString(),
    };
  }
}
