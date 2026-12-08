import 'reflect-metadata';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { Controller, Get, type INestApplication, Module, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { ErrorFilter } from '../../src/common/error.filter';
import { SessionTokens } from '../../src/crypto/session-token.service';
import { SigningKeys } from '../../src/crypto/signing-keys.service';
import { correlationMiddleware } from '../../src/observability/correlation';
import { OperatorGuard } from '../../src/common/guards/operator.guard';
import { PermissionGuard, RequiresPermission } from '../../src/common/guards/permission.guard';
import { SessionGuard } from '../../src/common/guards/session.guard';

/**
 * The three guards through a real Nest pipeline (FR-061, FR-087,
 * tokens.md *What services must do*). Every later endpoint relies on them.
 */
const pem = () =>
  generateKeyPairSync('rsa', { modulusLength: 3072 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const CREDENTIAL = 'operator-credential-for-tests-0123456789';

@Controller('t')
class Probe {
  @Get('roles')
  @RequiresPermission('roles.read')
  roles(): { ok: true } {
    return { ok: true };
  }

  @Get('operator')
  @UseGuards(OperatorGuard)
  operator(): { ok: true } {
    return { ok: true };
  }
}

describe('guards', () => {
  const keys = SigningKeys.fromPems({ 'k-1': pem() }, 'k-1');
  const tokens = new SessionTokens(keys, 600);
  let app: INestApplication;
  let base: string;

  beforeAll(async () => {
    @Module({
      controllers: [Probe],
      providers: [
        { provide: SessionTokens, useValue: tokens },
        { provide: ConfigService, useValue: new ConfigService({ AUTH_OPERATOR_CREDENTIAL: CREDENTIAL }) },
        SessionGuard,
        PermissionGuard,
        OperatorGuard,
      ],
    })
    class TestModule {}
    app = await NestFactory.create(TestModule, { logger: false });
    app.use(correlationMiddleware);
    app.useGlobalFilters(new ErrorFilter());
    await app.listen(0);
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/t`;
  });

  afterAll(() => app.close());

  const session = (perms: string[]) =>
    tokens.issue({ tenantId: randomUUID(), userId: randomUUID(), staffId: randomUUID(), perms });
  const get = (path: string, headers: Record<string, string> = {}) => fetch(base + path, { headers });

  describe('session and permission', () => {
    it('refuses no token, a malformed one, and one from another key', async () => {
      expect((await get('/roles')).status).toBe(401);
      expect((await get('/roles', { authorization: 'Bearer not.a.jwt' })).status).toBe(401);
      const foreign = await new SessionTokens(SigningKeys.fromPems({ 'k-1': pem() }, 'k-1'), 600).issue({
        tenantId: randomUUID(),
        userId: randomUUID(),
        staffId: randomUUID(),
        perms: ['roles.read'],
      });
      expect((await get('/roles', { authorization: `Bearer ${foreign}` })).status).toBe(401);
    });

    it('a valid session without the permission is 403; with it, through', async () => {
      expect((await get('/roles', { authorization: `Bearer ${await session(['roles.write'])}` })).status).toBe(403);
      expect((await get('/roles', { authorization: `Bearer ${await session(['roles.read'])}` })).status).toBe(200);
    });
  });

  describe('operator', () => {
    it('admits the credential and nothing else', async () => {
      expect((await get('/operator', { 'x-operator-credential': CREDENTIAL })).status).toBe(200);
      expect((await get('/operator')).status).toBe(401);
      expect((await get('/operator', { 'x-operator-credential': CREDENTIAL + 'x' })).status).toBe(401);
    });

    it('refuses any staff session, even an owner with every permission and the credential', async () => {
      const owner = await session(['roles.read', 'roles.write', 'staff_authorization.write']);
      expect((await get('/operator', { authorization: `Bearer ${owner}`, 'x-operator-credential': CREDENTIAL })).status).toBe(401);
    });
  });
});
