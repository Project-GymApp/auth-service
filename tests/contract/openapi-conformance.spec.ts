import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Controller, Get, Post, RequestMethod, type Type } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { parse } from 'yaml';
import { API_CONTROLLERS, OPERATOR_CONTROLLERS } from '../../src/app';

/**
 * T043 (FR-067, Constitution V). openapi/auth.yaml is the published contract;
 * every provider contract test is written against it.
 *
 * Every route the application serves must be in the document with the same
 * method, and on the right listener. Routes the document lists but nobody has
 * built yet are tolerated, so this passes as user stories land and fails the
 * moment code and contract drift.
 */
type Doc = { paths: Record<string, Record<string, { responses?: Record<string, unknown> }>> } & Record<string, unknown>;
const doc = parse(readFileSync(join(__dirname, '..', '..', 'openapi', 'auth.yaml'), 'utf8')) as Doc;
const METHODS = ['get', 'put', 'post', 'delete', 'patch'];

/** Every route a set of controllers serves, in OpenAPI form: `post /api/v1/roles/{roleId}`. */
function servedRoutes(controllers: Type[]): string[] {
  const routes: string[] = [];
  for (const ctrl of controllers) {
    const base = String(Reflect.getMetadata(PATH_METADATA, ctrl) ?? '');
    const proto = ctrl.prototype as Record<string, unknown>;
    for (const name of Object.getOwnPropertyNames(proto)) {
      const handler = proto[name];
      if (name === 'constructor' || typeof handler !== 'function' || !Reflect.hasMetadata(METHOD_METADATA, handler)) continue;
      const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as number].toLowerCase();
      const path = ['', base, String(Reflect.getMetadata(PATH_METADATA, handler))]
        .join('/')
        .replace(/\/+/g, '/')
        .replace(/\/$/, '')
        .replace(/:(\w+)/g, '{$1}');
      routes.push(`${method} ${path}`);
    }
  }
  return routes.sort();
}

function documented(): Set<string> {
  const ops = new Set<string>();
  for (const [path, item] of Object.entries(doc.paths)) {
    for (const m of METHODS) if (item[m]) ops.add(`${m} ${path}`);
  }
  return ops;
}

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
        'get /api/v1/permissions',
        'get /api/v1/roles',
        'post /api/v1/roles',
        'get /api/v1/roles/{roleId}',
        'patch /api/v1/roles/{roleId}',
        'put /api/v1/roles/{roleId}/permissions',
        'post /api/v1/roles/{roleId}/deactivate',
        'post /api/v1/roles/{roleId}/reactivate',
        'get /api/v1/staff/{staffId}/authorization',
        'put /api/v1/staff/{staffId}/roles/{roleId}',
        'delete /api/v1/staff/{staffId}/roles/{roleId}',
        'put /api/v1/staff/{staffId}/permissions/{code}',
        'delete /api/v1/staff/{staffId}/permissions/{code}',
        'get /internal/v1/.well-known/jwks.json',
        'put /operator/v1/tenants/{tenantId}/owner',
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
