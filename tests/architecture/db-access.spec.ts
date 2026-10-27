import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/**
 * The pool is the one thing that, imported anywhere, defeats isolation: a
 * client obtained outside withTenant() runs with no tenant set, reads nothing,
 * and looks like missing data (research R-002, tasks.md *must never have*).
 *
 * Outside src/persistence/: no `pg`, and from db.ts only withTenant and
 * asSystem - plus openDatabase/closeDatabase in the composition root alone.
 */
const SRC = join(__dirname, '..', '..', 'src');
const ALLOWED = new Set(['withTenant', 'asSystem', 'Tx']);
const COMPOSITION_ROOT = new Set(['app.ts']);
const LIFECYCLE = new Set(['openDatabase', 'closeDatabase']);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((e) => {
    const full = join(dir, e);
    return statSync(full).isDirectory() ? files(full) : full.endsWith('.ts') ? [full] : [];
  });
}

const IMPORT = /import\s+(type\s+)?(?:\{([^}]*)\}|([\w*\s,]+?))\s+from\s+['"]([^'"]+)['"]/g;

describe('architecture: database access', () => {
  const outside = files(SRC).filter((f) => !relative(SRC, f).startsWith(`persistence${sep}`));

  it('found the source tree', () => {
    expect(outside.length).toBeGreaterThan(5);
  });

  it.each(outside.map((f) => relative(SRC, f)))('%s', (file) => {
    const text = readFileSync(join(SRC, file), 'utf8');
    expect(text).not.toMatch(/require\(['"]pg['"]\)/);
    for (const m of text.matchAll(IMPORT)) {
      const [, , named, other, from] = m;
      expect({ file, from }).not.toEqual({ file, from: 'pg' });
      if (!/persistence\/db$/.test(from)) continue;

      expect({ file, defaultOrNamespace: other?.trim() }).toEqual({ file, defaultOrNamespace: undefined });
      const names = (named ?? '')
        .split(',')
        .map((n) => n.replace(/^\s*type\s+/, '').split(/\s+as\s+/)[0].trim())
        .filter(Boolean);
      for (const name of names) {
        const ok = ALLOWED.has(name) || (COMPOSITION_ROOT.has(file) && LIFECYCLE.has(name));
        expect({ file, name, ok }).toEqual({ file, name, ok: true });
      }
    }
  });
});
