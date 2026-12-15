import 'reflect-metadata';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { Controller, Get, type INestApplication, Module, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { ApiErrorFilter } from '../../src/common/filters/api-error.filter';
import { SessionTokens } from '../../src/crypto/session-token.service';
import { SigningKeys } from '../../src/crypto/signing-keys.service';
import { correlationMiddleware } from '../../src/observability/correlation';
import { OperatorGuard } from '../../src/common/guards/operator.guard';
import { PermissionGuard, RequiresPermission } from '../../src/common/guards/permission.guard';
import { SessionGuard } from '../../src/common/guards/session.guard';
import { ClientSessionGuard, RequiresClientSession } from '../../src/common/guards/client-session.guard';
import { SignJWT } from 'jose';

/**
 * The three guards through a real Nest pipeline. Every later endpoint relies on them.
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

  @Get('me')
  @RequiresClientSession()
  me(): { ok: true } {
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
        ClientSessionGuard,
        PermissionGuard,
        OperatorGuard,
      ],
    })
    class TestModule {}
    app = await NestFactory.create(TestModule, { logger: false });
    app.use(correlationMiddleware);
    app.useGlobalFilters(new ApiErrorFilter());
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

  describe('client session (013 R-903)', () => {
    const client = () => tokens.issue({ tenantId: randomUUID(), userId: randomUUID(), clientId: randomUUID() });

    it('admits a client session on a client route, carrying no staff and no perms', async () => {
      const token = await client();
      const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) as Record<string, unknown>;
      expect(claims.client).toEqual(expect.any(String));
      expect(claims).not.toHaveProperty('staff');
      expect(claims).not.toHaveProperty('perms');
      expect((await get('/me', { authorization: `Bearer ${token}` })).status).toBe(200);
    });

    it('refuses a client session on a staff route, and a staff session on a client route, as unauthenticated', async () => {
      expect((await get('/roles', { authorization: `Bearer ${await client()}` })).status).toBe(401);
      expect((await get('/me', { authorization: `Bearer ${await session(['roles.read'])}` })).status).toBe(401);
    });

    it('refuses a token naming both profiles on either route', async () => {
      const { kid, privateKey } = keys.signer;
      const both = await new SignJWT({ tenant: randomUUID(), staff: randomUUID(), client: randomUUID(), perms: ['roles.read'] })
        .setProtectedHeader({ alg: 'RS256', kid, typ: 'JWT' })
        .setIssuer('virtue-auth')
        .setSubject(randomUUID())
        .setIssuedAt()
        .setExpirationTime('600s')
        .setJti(randomUUID())
        .sign(privateKey);
      expect((await get('/me', { authorization: `Bearer ${both}` })).status).toBe(401);
      expect((await get('/roles', { authorization: `Bearer ${both}` })).status).toBe(401);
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
