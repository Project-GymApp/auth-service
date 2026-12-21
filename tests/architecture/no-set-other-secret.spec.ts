import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { API_CONTROLLERS, OPERATOR_CONTROLLERS } from '../../src/app';
import { doc, documented, servedRoutes } from '../support/routes';

/**
 * No operation, through any interface, lets anyone
 * set another person's secret - not the operator, not the owner-level role.
 * Two paths set a gym person's secret, and two an operator's (015), and each acts on
 * exactly one person it does not
 * choose from the request: the capability's own holder, or the session's own
 * subject.
 */
const SRC = join(__dirname, '..', '..', 'src');
const SECRET_FIELDS = ['secret', 'password', 'newSecret', 'currentSecret', 'currentPassword', 'newPassword'];

/** The only operations that accept a secret, and whose secret each sets. */
const ALLOWED: Record<string, string> = {
  'post /api/v1/auth/sign-in': 'none - it only verifies',
  'post /api/v1/auth/secret': "the capability holder's",
  'post /api/v1/auth/secret/change': "the session subject's",
  'post /operator/v1/session': 'none - it only verifies',
  'post /operator/v1/access': "the invitation holder's",
  'post /operator/v1/recovery/redeem': "the recovery link holder's",
  'post /operator/v1/me/password': "the session's own operator's",
};

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((e) => {
    const full = join(dir, e);
    return statSync(full).isDirectory() ? files(full) : full.endsWith('.ts') ? [full] : [];
  });
}

type Node = Record<string, unknown>;
function bodyFields(method: string, path: string): string[] {
  const op = ((doc.paths as Node)[path] as Node)[method] as Node;
  const schema = ((((op.requestBody as Node | undefined)?.content as Node | undefined)?.['application/json'] as Node | undefined)?.schema ?? {}) as Node;
  return Object.keys((schema.properties as Node | undefined) ?? {});
}

describe('architecture: nobody sets another person\'s secret', () => {
  it('only the allowed operations accept a secret in their body - and none names a person to set it for', () => {
    const accepting = [...documented()].filter((route) => {
      const [method, path] = route.split(' ');
      return bodyFields(method, path).some((f) => SECRET_FIELDS.includes(f));
    });
    expect(accepting.sort()).toEqual(Object.keys(ALLOWED).sort());
    for (const route of accepting) {
      const [method, path] = route.split(' ');
      expect({ route, pathNamesSomeone: /\{(staffId|userId|tenantId)\}/.test(path) }).toEqual({ route, pathNamesSomeone: false });
      expect({ route, bodyNamesSomeone: bodyFields(method, path).some((f) => ['staffId', 'userId', 'credentialId', 'operatorId'].includes(f)) }).toEqual({
        route,
        bodyNamesSomeone: false,
      });
    }
  });

  it('every served route is in the document, so the check above sees all of them', () => {
    const ops = documented();
    expect(servedRoutes([...API_CONTROLLERS, ...OPERATOR_CONTROLLERS]).filter((r) => !ops.has(r))).toEqual([]);
  });

  it('a stored hash is written only where its own holder sets it: redemption and change, and an operator\'s access', () => {
    const writers = files(SRC)
      .filter((f) => /\bpasswordHash: hash\b/.test(readFileSync(f, 'utf8')))
      .map((f) => relative(SRC, f).split(sep).join('/'))
      .sort();
    expect(writers).toEqual(['operators/access.service.ts', 'secrets/change.service.ts', 'secrets/redemption.service.ts']);
  });

  it('each writer picks the credential from the capability or the session - never from the request', () => {
    const read = (f: string) => readFileSync(join(SRC, f), 'utf8');
    expect(read('secrets/redemption.service.ts')).toMatch(/em\.update\(\s*Credential,\s*\{ id: live\.credentialId \},\s*\{\s*passwordHash: hash/);
    // The session's own profile - staff or, since 013, client - and nothing from the request.
    expect(read('secrets/change.service.ts')).toMatch(/const staffId = 'staffId' in session \? session\.staffId : null;/);
    expect(read('secrets/change.service.ts')).toMatch(/const profile = staffId \? \{ staffId \} : \{ clientId: \(session as \{ clientId: string \}\)\.clientId \};/);
    expect(read('secrets/change.service.ts')).toMatch(/where: \{ \.\.\.profile, userId: session\.userId \}/);
    expect(read('secrets/change.service.ts')).toMatch(/em\.update\(\s*Credential,\s*\{ id: credential\.id \},\s*\{\s*passwordHash: hash/);
  });
});
