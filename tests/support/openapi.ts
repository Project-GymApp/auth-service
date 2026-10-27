import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

/**
 * Checks a response against openapi/auth.yaml - the published contract every
 * provider test is written against (T043). The status must be one the
 * operation declares, and a JSON body must carry exactly what its schema
 * requires and nothing it does not allow.
 *
 * Deliberately shallow: top-level properties of object schemas, which is
 * where a leaked field or a renamed one shows up.
 */
type Node = Record<string, unknown>;
const doc = parse(readFileSync(join(__dirname, '..', '..', 'openapi', 'auth.yaml'), 'utf8')) as Node;

function deref(node: unknown): Node | undefined {
  let n = node as Node | undefined;
  while (n && typeof n.$ref === 'string') {
    n = (n.$ref as string)
      .slice(2)
      .split('/')
      .reduce<unknown>((acc, k) => (acc as Node | undefined)?.[k], doc) as Node | undefined;
  }
  return n;
}

export async function expectConforms(res: Response, method: string, path: string): Promise<unknown> {
  const op = ((doc.paths as Node)[path] as Node | undefined)?.[method.toLowerCase()] as Node | undefined;
  if (!op) throw new Error(`${method} ${path} is not in the OpenAPI document`);
  const response = deref((op.responses as Node)[String(res.status)]);
  if (!response) throw new Error(`${method} ${path} answered ${res.status}, which the document does not declare`);

  const text = await res.text();
  const content = response.content as Node | undefined;
  if (!content) {
    if (text !== '') throw new Error(`${method} ${path} ${res.status} must have an empty body`);
    return undefined;
  }
  const body = JSON.parse(text) as Node;
  const schema = deref((Object.values(content)[0] as Node).schema);
  if (schema?.type === 'object' && schema.properties) {
    const allowed = Object.keys(schema.properties as Node);
    const required = (schema.required as string[] | undefined) ?? [];
    const keys = Object.keys(body);
    const missing = required.filter((k) => !keys.includes(k));
    const extra = keys.filter((k) => !allowed.includes(k));
    if (missing.length || extra.length) {
      throw new Error(`${method} ${path} ${res.status}: missing [${missing}] unexpected [${extra}]`);
    }
  }
  return body;
}
