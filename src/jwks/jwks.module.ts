import { Module } from '@nestjs/common';
import { JwksController } from './jwks.controller';

/** C13: verification material for every service that checks a session locally. */
@Module({ controllers: [JwksController] })
export class JwksModule {}
