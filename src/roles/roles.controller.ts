import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiError } from '../common/errors/api-error';
import { RequiresPermission } from '../common/guards/permission.guard';
import type { AuthenticatedRequest } from '../common/interfaces/authenticated-request.interface';
import { CreateRoleDto } from './dto/create-role.dto';
import { ListRolesQuery } from './dto/list-roles.query';
import { RecomposeRoleDto } from './dto/recompose-role.dto';
import { UpdateRoleDto } from './dto/update-role.dto';
import { RolesService } from './roles.service';
import type { RoleView } from './interfaces/role-view.interface';

/**
 * Roles and their composition. The gym is the session's; a role id from another gym is
 * not found.
 */
@Controller('api/v1/roles')
export class RolesController {
  constructor(private readonly roles: RolesService) {}

  @Get()
  @RequiresPermission('roles.read')
  list(@Req() req: AuthenticatedRequest, @Query() q: ListRolesQuery): Promise<{ items: RoleView[]; nextCursor: string | null }> {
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
  create(@Req() req: AuthenticatedRequest, @Body() body: CreateRoleDto): Promise<RoleView> {
    return this.roles.create(req.auth, body);
  }

  @Patch(':roleId')
  @RequiresPermission('roles.write')
  update(@Req() req: AuthenticatedRequest, @Param('roleId') roleId: string, @Body() body: UpdateRoleDto): Promise<RoleView> {
    if (body.name === undefined && body.description === undefined) {
      throw new ApiError(400, 'bad-request', 'Malformed request', undefined, ['(body)']);
    }
    return this.roles.update(req.auth, roleId, body);
  }

  @Put(':roleId/permissions')
  @RequiresPermission('roles.write')
  recompose(@Req() req: AuthenticatedRequest, @Param('roleId') roleId: string, @Body() body: RecomposeRoleDto): Promise<RoleView> {
    return this.roles.recompose(req.auth, roleId, body.permissions);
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
