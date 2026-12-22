import { Module } from '@nestjs/common';
import { CredentialsModule } from '../sign-in/credentials.module';
import { AccessController } from './access.controller';
import { AccessService } from './access.service';
import { EntranceController } from './entrance.controller';
import { EntranceService } from './entrance.service';
import { OperatorLinksService } from './operator-links.service';
import { OperatorSessionsService } from './operator-sessions.service';
import { OperatorsController } from './operators.controller';
import { OperatorsService } from './operators.service';

/** Virtue's operators and the console's entrance (015). Served on the operator listener, 9083, and nowhere else. */
@Module({
  imports: [CredentialsModule],
  controllers: [EntranceController, AccessController, OperatorsController],
  providers: [EntranceService, AccessService, OperatorsService, OperatorLinksService, OperatorSessionsService],
})
export class OperatorsModule {}
