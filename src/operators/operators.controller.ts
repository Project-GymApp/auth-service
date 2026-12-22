import { Body, Controller, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { CurrentOperator } from '../common/decorators/current-operator.decorator';
import { OperatorSessionGuard } from '../common/guards/operator-session.guard';
import type { OperatorClaims } from '../crypto/interfaces/operator-claims.interface';
import { InviteOperatorDto } from './dto/invite-operator.dto';
import type { OperatorDetail } from './interfaces/operator-detail.interface';
import type { OperatorView } from './interfaces/operator-view.interface';
import { OperatorsService } from './operators.service';

/** Operators looking after who is one (015 FR-022). Never deleted, and never oneself. */
@Controller('operator/v1/operators')
@UseGuards(OperatorSessionGuard)
export class OperatorsController {
  constructor(private readonly operators: OperatorsService) {}

  @Get()
  async list(@CurrentOperator() actor: OperatorClaims): Promise<{ items: OperatorView[] }> {
    return { items: await this.operators.list(actor) };
  }

  @Get(':operatorId')
  detail(@CurrentOperator() actor: OperatorClaims, @Param('operatorId') operatorId: string): Promise<OperatorDetail> {
    return this.operators.detail(actor, operatorId);
  }

  @Post()
  invite(@CurrentOperator() actor: OperatorClaims, @Body() body: InviteOperatorDto): Promise<OperatorView> {
    return this.operators.invite(body, actor);
  }

  @Post(':operatorId/restart')
  @HttpCode(200)
  restart(@CurrentOperator() actor: OperatorClaims, @Param('operatorId') operatorId: string): Promise<OperatorView> {
    return this.operators.restart({ id: operatorId }, actor);
  }

  @Post(':operatorId/deactivate')
  @HttpCode(200)
  deactivate(@CurrentOperator() actor: OperatorClaims, @Param('operatorId') operatorId: string): Promise<OperatorView> {
    return this.operators.deactivate(operatorId, actor);
  }
}
