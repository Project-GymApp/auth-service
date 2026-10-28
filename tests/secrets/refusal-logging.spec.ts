import { RunningService, type Gym } from '../support/service';
import { SecretsHarness } from './harness';

/**
 * US8 AS-8: every refused sign-in is logged with its tenant and its outcome,
 * and never with the submitted password, the stored hash, the address, or
 * any identifier of the person.
 *
 * And every recovery request is logged the same way: tenant and outcome, never
 * the address it named.
 */
interface Line {
  scope?: string;
  message?: string;
  tenantId?: string;
  outcome?: string;
  [k: string]: unknown;
}

/** Parses every JSON log line written to stdout, while the harness captures everything. */
function captureLines(h: SecretsHarness): { lines: Line[]; release: () => void } {
  const lines: Line[] = [];
  const original = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
    for (const text of String(chunk).split('\n').filter(Boolean)) {
      try {
        lines.push(JSON.parse(text));
      } catch {
        // not one of ours
      }
    }
    return (original as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stdout.write;
  h.captureOutput();
  return {
    lines,
    release: () => {
      h.stopCapturing();
      process.stdout.write = original;
    },
  };
}

describe('secrets: refusal logging', () => {
  let svc: RunningService;

  beforeAll(async () => {
    svc = await RunningService.start();
  });

  afterAll(() => svc.close());

  it('each refusal logs tenant and outcome, and nothing about the person', async () => {
    const g = await svc.activatedOwner();
    const locked = await svc.activatedOwner();
    await svc.owner.query("UPDATE credentials SET locked_until = now() + interval '1 hour' WHERE staff_id = $1", [locked.owner.staffId]);
    const suspended = await svc.activatedOwner();
    suspended.tenant.status = 'SUSPENDED';

    const hashes = (await svc.owner.query<{ password_hash: string }>('SELECT password_hash FROM credentials WHERE password_hash IS NOT NULL'))
      .rows.map((r) => r.password_hash);

    const attempts: Array<[string, Gym, string, string, string | undefined]> = [
      // [expected outcome, gym, password, email, slug]
      ['wrong_secret', g, 'a wrong secret entirely', g.owner.email, undefined],
      ['unknown_person', g, g.secret, 'stranger-nobody@example.test', undefined],
      ['locked', locked, locked.secret, locked.owner.email, undefined],
      ['gym_not_usable', suspended, suspended.secret, suspended.owner.email, undefined],
      ['unknown_gym', g, g.secret, g.owner.email, 'no-such-gym-at-all'],
    ];

    const h = new SecretsHarness();
    h.watch(...hashes, g.secret, locked.secret, suspended.secret, 'a wrong secret entirely');
    h.watch(g.owner.email, locked.owner.email, suspended.owner.email, 'stranger-nobody@example.test');
    for (const p of [g, locked, suspended]) h.watch(p.owner.userId, p.owner.staffId!);

    const { lines, release } = captureLines(h);
    try {
      for (const [, gym, password, email, slug] of attempts) {
        expect((await svc.signIn(gym, password, email, slug ?? gym.tenant.slug)).status).toBe(401);
      }
    } finally {
      release();
    }

    const refusals = lines.filter((l) => l.scope === 'sign-in' && l.message === 'sign-in refused');
    expect(refusals.map((l) => l.outcome)).toEqual(attempts.map(([outcome]) => outcome));
    attempts.forEach(([outcome, gym], i) => {
      // The tenant is known once the short code resolved; never invented when it did not.
      expect(refusals[i].tenantId).toBe(outcome === 'unknown_gym' ? undefined : gym.tenant.tenantId);
      expect(typeof refusals[i].correlationId).toBe('string');
    });
    h.assertClean('refused sign-in logging');
  });

  it('each recovery request logs tenant and outcome, and never the address', async () => {
    const g = await svc.activatedOwner();
    const client = svc.stubs.addStaff(g.tenant.tenantId, { staffId: null, staffStatus: null });
    const cases: Array<[string, string, string]> = [
      // [expected outcome, email, slug]
      ['issued', g.owner.email, g.tenant.slug],
      ['unknown_person', 'stranger-somebody@example.test', g.tenant.slug],
      ['no_staff_profile', client.email, g.tenant.slug],
      ['unknown_gym', g.owner.email, 'no-such-gym-at-all'],
    ];
    const h = new SecretsHarness();
    h.watch(g.owner.email, client.email, 'stranger-somebody@example.test', g.owner.userId, g.owner.staffId!);

    const { lines, release } = captureLines(h);
    try {
      for (const [, email, slug] of cases) expect((await svc.recover(g, email, slug)).status).toBe(202);
    } finally {
      release();
    }

    const logged = lines.filter((l) => l.scope === 'recovery' && l.message === 'recovery');
    expect(logged.map((l) => l.outcome)).toEqual(cases.map(([outcome]) => outcome));
    cases.forEach(([outcome], i) => {
      expect(logged[i].tenantId).toBe(outcome === 'unknown_gym' ? undefined : g.tenant.tenantId);
      expect(typeof logged[i].correlationId).toBe('string');
    });
    h.assertClean('recovery logging');
  });
});
