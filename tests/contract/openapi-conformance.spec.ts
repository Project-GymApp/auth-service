import { Controller, Get, Post, type Type } from '@nestjs/common';
import { API_CONTROLLERS, OPERATOR_CONTROLLERS } from '../../src/app';
import { doc, documented, servedRoutes } from '../support/routes';

/**
 * T043. openapi/auth.yaml is the published contract;
 * every provider contract test is written against it.
 *
 * Every route the application serves must be in the document with the same
 * method, and on the right listener. Routes the document lists but nobody has
 * built yet are tolerated, so this passes as user stories land and fails the
 * moment code and contract drift.
 */
const METHODS = ['get', 'put', 'post', 'delete', 'patch'];

function undocumented(controllers: Type[]): string[] {
  const ops = documented();
  return servedRoutes(controllers).filter((r) => !ops.has(r));
}

describe('contract: OpenAPI conformance', () => {
  it('documents every endpoint in contracts/README.md', () => {
    expect([...documented()].sort()).toEqual(
      [
        'post /api/v1/auth/sign-in',
        'post /api/v1/auth/refresh',
        'post /api/v1/auth/revoke',
        'post /api/v1/auth/recovery',
        'post /api/v1/auth/secret',
        'post /api/v1/auth/secret/change',
        'post /api/v1/me/email-change',
        'post /api/v1/auth/email-change/confirm',
        'get /api/v1/permissions',
        'get /api/v1/roles',
        'post /api/v1/roles',
        'get /api/v1/roles/{roleId}',
        'patch /api/v1/roles/{roleId}',
        'put /api/v1/roles/{roleId}/permissions',
        'post /api/v1/roles/{roleId}/deactivate',
        'post /api/v1/roles/{roleId}/reactivate',
        'get /api/v1/staff/{staffId}/authorization',
        'post /api/v1/staff/{staffId}/access',
        'get /api/v1/clients/{clientId}/portal-access',
        'post /api/v1/clients/{clientId}/portal-access',
        'delete /api/v1/clients/{clientId}/portal-access',
        'put /api/v1/staff/{staffId}/roles/{roleId}',
        'delete /api/v1/staff/{staffId}/roles/{roleId}',
        'put /api/v1/staff/{staffId}/permissions/{code}',
        'delete /api/v1/staff/{staffId}/permissions/{code}',
        'get /internal/v1/.well-known/jwks.json',
        'post /internal/v1/oauth/token',
        'put /internal/v1/tenants/{tenantId}/owner',
        'put /operator/v1/tenants/{tenantId}/owner',
        'post /operator/v1/session',
        'post /operator/v1/session/renew',
        'post /operator/v1/session/end',
        'post /operator/v1/access/enrolment',
        'post /operator/v1/access',
        'post /operator/v1/recovery',
        'post /operator/v1/recovery/redeem',
        'get /operator/v1/me',
        'post /operator/v1/me/password',
        'get /operator/v1/operators',
        'post /operator/v1/operators',
        'get /operator/v1/operators/{operatorId}',
        'post /operator/v1/operators/{operatorId}/restart',
        'post /operator/v1/operators/{operatorId}/deactivate',
      ].sort(),
    );
  });

  it('every operation declares responses, and every $ref resolves', () => {
    for (const [path, item] of Object.entries(doc.paths)) {
      for (const m of METHODS) {
        if (item[m]) expect({ op: `${m} ${path}`, has: Object.keys(item[m].responses ?? {}).length > 0 }).toEqual({ op: `${m} ${path}`, has: true });
      }
    }
    const refs = JSON.stringify(doc).match(/"\$ref":"#\/[^"]+"/g) ?? [];
    for (const ref of refs) {
      const pointer = ref.slice(10, -1).split('/');
      let node: unknown = doc;
      for (const key of pointer) node = (node as Record<string, unknown> | undefined)?.[key];
      expect({ ref, resolves: node !== undefined }).toEqual({ ref, resolves: true });
    }
  });

  it('the application serves no route the document lacks', () => {
    expect(undocumented([...API_CONTROLLERS, ...OPERATOR_CONTROLLERS])).toEqual([]);
  });

  it('operator routes are on the operator listener only, and nothing else is', () => {
    expect(servedRoutes(API_CONTROLLERS).filter((r) => r.includes(' /operator/'))).toEqual([]);
    expect(servedRoutes(OPERATOR_CONTROLLERS).filter((r) => !r.includes(' /operator/v1/'))).toEqual([]);
  });

  // The control: without it, a checker that found no routes at all would pass.
  it('detects an undocumented route and a wrong method', () => {
    @Controller('api/v1/roles')
    class Drifted {
      @Get(':roleId')
      get(): void {}
      @Post(':roleId/archive')
      archive(): void {}
      @Get(':roleId/permissions')
      wrongMethod(): void {}
    }
    expect(undocumented([Drifted])).toEqual(['get /api/v1/roles/{roleId}/permissions', 'post /api/v1/roles/{roleId}/archive']);
  });
});
