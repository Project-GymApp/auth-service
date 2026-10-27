import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import { RequiresPermission } from '../../security/permission.guard';
import type { AuthenticatedRequest } from '../../security/session.guard';
import { Roles, type RoleView } from '../../domain/roles';
import { parseBody } from '../validation';

/**
 * Roles and their composition (contracts/README.md, *Tenant-facing
 * administration*). The gym is the session's; a role id from another gym is
 * not found.
 */
const name = z.string().trim().min(1).max(100);
const description = z.string().max(1000).nullable();
const codes = z.array(z.string().max(100)).max(200);

const createBody = z.object({ name, description: description.optional(), permissions: codes }).strict();
const updateBody = z
  .object({ name: name.optional(), description: description.optional() })
  .strict()
  .refine((b) => Object.keys(b).length > 0, { message: 'nothing to change' });
const composeBody = z.object({ permissions: codes }).strict();
const listQuery = z
  .object({ limit: z.coerce.number().int().min(1).max(200).default(50), cursor: z.string().max(100).optional() })
  .strict();

@Controller('api/v1/roles')
export class RolesController {
  constructor(private readonly roles: Roles) {}

  @Get()
  @RequiresPermission('roles.read')
  list(@Req() req: AuthenticatedRequest, @Query() raw: unknown): Promise<{ items: RoleView[]; nextCursor: string | null }> {
    const q = parseBody(listQuery, raw);
    return this.roles.list(req.auth, q.limit, q.cursor);
  }

  @Get(':roleId')
  @RequiresPermission('roles.read')
  get(@Req() req: AuthenticatedRequest, @Param('roleId') roleId: string): Promise<RoleView> {
    return this.roles.get(req.auth, roleId);
  }

  @Post()
  @HttpCode(201)
  @RequiresPermission('roles.write')
  create(@Req() req: AuthenticatedRequest, @Body() raw: unknown): Promise<RoleView> {
    return this.roles.create(req.auth, parseBody(createBody, raw));
  }

  @Patch(':roleId')
  @RequiresPermission('roles.write')
  update(@Req() req: AuthenticatedRequest, @Param('roleId') roleId: string, @Body() raw: unknown): Promise<RoleView> {
    return this.roles.update(req.auth, roleId, parseBody(updateBody, raw));
  }

  @Put(':roleId/permissions')
  @RequiresPermission('roles.write')
  recompose(@Req() req: AuthenticatedRequest, @Param('roleId') roleId: string, @Body() raw: unknown): Promise<RoleView> {
    return this.roles.recompose(req.auth, roleId, parseBody(composeBody, raw).permissions);
  }

  @Post(':roleId/deactivate')
  @HttpCode(200)
  @RequiresPermission('roles.write')
  deactivate(@Req() req: AuthenticatedRequest, @Param('roleId') roleId: string): Promise<RoleView> {
    return this.roles.setStatus(req.auth, roleId, 'INACTIVE');
  }

  @Post(':roleId/reactivate')
  @HttpCode(200)
  @RequiresPermission('roles.write')
  reactivate(@Req() req: AuthenticatedRequest, @Param('roleId') roleId: string): Promise<RoleView> {
    return this.roles.setStatus(req.auth, roleId, 'ACTIVE');
  }
}
