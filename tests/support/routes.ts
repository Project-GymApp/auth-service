import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RequestMethod, type Type } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { parse } from 'yaml';

/**
 * Routes, in OpenAPI form (`post /api/v1/roles/{roleId}`), from the two
 * places that define them: the published document and the controllers. The
 * conformance suite compares them; the cross-tenant suite requires a case for
 * every route actually served.
 */
type Doc = { paths: Record<string, Record<string, { responses?: Record<string, unknown> }>> } & Record<string, unknown>;
export const doc = parse(readFileSync(join(__dirname, '..', '..', 'openapi', 'auth.yaml'), 'utf8')) as Doc;
const METHODS = ['get', 'put', 'post', 'delete', 'patch'];

/** Every route a set of controllers serves. */
export function servedRoutes(controllers: Type[]): string[] {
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

/** Every operation the published document lists. */
export function documented(): Set<string> {
  const ops = new Set<string>();
  for (const [path, item] of Object.entries(doc.paths)) {
    for (const m of METHODS) if (item[m]) ops.add(`${m} ${path}`);
  }
  return ops;
}
