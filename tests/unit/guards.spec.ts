import 'reflect-metadata';
import { createPublicKey, generateKeyPairSync, randomUUID } from 'node:crypto';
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
import { OperatorSessionGuard } from '../../src/common/guards/operator-session.guard';
import { CurrentOperator } from '../../src/common/decorators/current-operator.decorator';
import type { OperatorClaims } from '../../src/crypto/interfaces/operator-claims.interface';
import { OperatorTokens } from '../../src/crypto/operator-token.service';
import { SignJWT } from 'jose';

/**
 * The guards through a real Nest pipeline. Every later endpoint relies on them.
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

  @Get('console')
  @UseGuards(OperatorSessionGuard)
  console(@CurrentOperator() operator: OperatorClaims): OperatorClaims {
    return operator;
  }
}

describe('guards', () => {
  const keys = SigningKeys.fromPems({ 'k-1': pem() }, 'k-1');
  const tokens = new SessionTokens(keys, 600);
  const operatorTokens = new OperatorTokens(keys);
  let app: INestApplication;
  let base: string;

  beforeAll(async () => {
    @Module({
      controllers: [Probe],
      providers: [
        { provide: SessionTokens, useValue: tokens },
        { provide: OperatorTokens, useValue: operatorTokens },
        { provide: ConfigService, useValue: new ConfigService({ AUTH_OPERATOR_CREDENTIAL: CREDENTIAL }) },
        SessionGuard,
        ClientSessionGuard,
        PermissionGuard,
        OperatorGuard,
        OperatorSessionGuard,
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

  describe('operator session (015 R-1103)', () => {
    const operatorId = randomUUID();
    const sessionId = randomUUID();
    const inAnHour = () => new Date(Date.now() + 3_600_000);
    const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
    const valid = async () => (await operatorTokens.issue({ operatorId, sessionId }, inAnHour())).token;

    /** A token right in every way but what `change` alters. */
    const altered = (change: { typ?: string; aud?: string; expiresAt?: number; claims?: Record<string, unknown> }) => {
      const now = Math.floor(Date.now() / 1000);
      return new SignJWT({ sid: sessionId, token_use: 'operator', ...change.claims })
        .setProtectedHeader({ alg: 'RS256', kid: keys.signer.kid, typ: change.typ ?? 'op+jwt' })
        .setIssuer('virtue-auth')
        .setAudience(change.aud ?? 'virtue-console')
        .setSubject(operatorId)
        .setIssuedAt(now - 60)
        .setExpirationTime(change.expiresAt ?? now + 45)
        .sign(keys.signer.privateKey);
    };

    it('admits the operator and says who it is, with at most 45 seconds of life', async () => {
      const res = await get('/console', bearer(await valid()));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ operatorId, sessionId });
      expect((await operatorTokens.issue({ operatorId, sessionId }, inAnHour())).expiresIn).toBe(45);
      expect((await operatorTokens.issue({ operatorId, sessionId }, new Date(Date.now() + 20_000))).expiresIn).toBeLessThanOrEqual(20);
      expect((await get('/console', bearer(await altered({})))).status).toBe(200);
    });

    it('refuses a token that is not exactly an operator\'s', async () => {
      const wrong = [
        { typ: 'JWT' },
        { typ: 'svc+jwt' },
        { aud: 'organization' },
        { claims: { token_use: 'service' } },
        { claims: { token_use: undefined } },
        { claims: { sid: 'not-a-uuid' } },
        { claims: { tenant: randomUUID() } },
        { claims: { perms: ['roles.read'] } },
        { claims: { scope: 'plans.read' } },
      ];
      for (const change of wrong) expect({ change, status: (await get('/console', bearer(await altered(change)))).status }).toEqual({ change, status: 401 });
    });

    it('allows a few seconds of clock difference and no more than ten', async () => {
      const ago = (seconds: number) => altered({ expiresAt: Math.floor(Date.now() / 1000) - seconds });
      expect((await get('/console', bearer(await ago(5)))).status).toBe(200);
      expect((await get('/console', bearer(await ago(11)))).status).toBe(401);
    });

    it('pins the algorithm: neither none nor HS256 under the public key', async () => {
      const [, body] = (await valid()).split('.');
      const none = `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'op+jwt', kid: 'k-1' })).toString('base64url')}.${body}.`;
      expect((await get('/console', bearer(none))).status).toBe(401);
      const publicKey = createPublicKey(keys.signer.privateKey).export({ type: 'spki', format: 'pem' });
      const hs = await new SignJWT({ sid: sessionId, token_use: 'operator' })
        .setProtectedHeader({ alg: 'HS256', kid: 'k-1', typ: 'op+jwt' })
        .setIssuer('virtue-auth')
        .setAudience('virtue-console')
        .setSubject(operatorId)
        .setExpirationTime('45s')
        .sign(Buffer.from(publicKey));
      expect((await get('/console', bearer(hs))).status).toBe(401);
    });

    it('refuses the shared credential, alone or beside a session, and every gym session', async () => {
      expect((await get('/console')).status).toBe(401);
      expect((await get('/console', { 'x-operator-credential': CREDENTIAL })).status).toBe(401);
      expect((await get('/console', { ...bearer(await valid()), 'x-operator-credential': CREDENTIAL })).status).toBe(401);
      expect((await get('/console', bearer(await session(['roles.read'])))).status).toBe(401);
    });

    it('is no gym session, and no way past the shared credential', async () => {
      for (const path of ['/roles', '/me', '/operator']) expect((await get(path, bearer(await valid()))).status).toBe(401);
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
