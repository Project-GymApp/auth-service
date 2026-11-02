import { createHash } from 'node:crypto';
import { hashSecret } from '../../src/crypto/password';
import { Secret } from '../../src/common/sensitive';
import { RunningService, type Gym } from '../support/service';

/**
 * Renewal (FR-034-FR-036, research R-007, US2 AS-2, AS-3, AS-5, SC-013).
 */
describe('renewal', () => {
  let svc: RunningService;
  let owner: Gym & { secret: string };

  beforeAll(async () => {
    svc = await RunningService.start();
    owner = await svc.activatedOwner();
  });

  afterAll(() => svc.close());

  beforeEach(() => {
    svc.stubs.mode.people = 'answer';
    svc.stubs.mode.organization = 'answer';
    owner.tenant.status = 'ACTIVE';
    owner.owner.active = true;
  });

  const hash = (token: string) => createHash('sha256').update(token).digest();
  const expiryOf = async (token: string) =>
    (await svc.owner.query('SELECT expires_at FROM refresh_tokens WHERE token_hash = $1', [hash(token)])).rows[0].expires_at as Date;

  /** A receptionist with a set secret and nothing granted. */
  async function receptionist(): Promise<Gym & { secret: string }> {
    const person = svc.stubs.addStaff(owner.tenant.tenantId);
    const secret = `receptionist secret ${person.staffId}`;
    await svc.owner.query('INSERT INTO credentials (tenant_id, user_id, staff_id, password_hash) VALUES ($1, $2, $3, $4)', [
      owner.tenant.tenantId,
      person.userId,
      person.staffId,
      await hashSecret(new Secret(secret)),
    ]);
    return { tenant: owner.tenant, owner: person, secret };
  }

  it('AS-2, AS-3: a renewal issues a fresh pair; the presented token cannot be used again', async () => {
    const first = await svc.session(owner, owner.secret);
    const res = await svc.refresh(first.refreshToken);
    expect(res.status).toBe(200);
    const next = (await res.json()) as { accessToken: string; refreshToken: string };
    await expect(svc.w.tokens.verify(next.accessToken)).resolves.toMatchObject({ tenantId: owner.tenant.tenantId });
    expect((await svc.refresh(first.refreshToken)).status).toBe(401);
    expect((await svc.refresh(next.refreshToken)).status).toBe(200);

    const { rows } = await svc.owner.query('SELECT revoked_reason FROM refresh_tokens WHERE token_hash = $1', [hash(first.refreshToken)]);
    expect(rows[0].revoked_reason).toBe('ROTATED');
  });

  it('the successor inherits the original expiry: 12 hours from sign-in, not from renewal', async () => {
    const first = await svc.session(owner, owner.secret);
    const original = await expiryOf(first.refreshToken);
    expect((original.getTime() - Date.now()) / 3_600_000).toBeGreaterThan(11.99);
    const next = (await (await svc.refresh(first.refreshToken)).json()) as { refreshToken: string };
    expect(await expiryOf(next.refreshToken)).toEqual(original);
  });

  it('FR-036: concurrent renewals of one token yield exactly one winner', async () => {
    const { refreshToken } = await svc.session(owner, owner.secret);
    const statuses = await Promise.all(Array.from({ length: 6 }, () => svc.refresh(refreshToken).then((r) => r.status)));
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect(statuses.filter((s) => s === 401)).toHaveLength(5);
  });

  it.each([
    ['People refuses', 'people', 'refuse'],
    ['People hangs', 'people', 'hang'],
    ['Organization refuses', 'organization', 'refuse'],
  ] as const)('%s: 401, and the token still works once it returns', async (_case, service, mode) => {
    const { refreshToken } = await svc.session(owner, owner.secret);
    svc.stubs.mode[service] = mode;
    expect((await svc.refresh(refreshToken)).status).toBe(401);
    svc.stubs.mode[service] = 'answer';
    expect((await svc.refresh(refreshToken)).status).toBe(200);
  });

  it('refused when the employee is no longer active, or the gym is suspended (FR-034, FR-040)', async () => {
    const a = await svc.session(owner, owner.secret);
    owner.owner.active = false;
    expect((await svc.refresh(a.refreshToken)).status).toBe(401);
    owner.owner.active = true;

    const b = await svc.session(owner, owner.secret);
    owner.tenant.status = 'SUSPENDED';
    expect((await svc.refresh(b.refreshToken)).status).toBe(401);
  });

  it('refused once the credential is gone (deactivated employee)', async () => {
    const r = await receptionist();
    const { refreshToken } = await svc.session(r, r.secret);
    await svc.owner.query('DELETE FROM credentials WHERE staff_id = $1', [r.owner.staffId]);
    expect((await svc.refresh(refreshToken)).status).toBe(401);
  });

  it('refused once expired', async () => {
    const { refreshToken } = await svc.session(owner, owner.secret);
    await svc.owner.query("UPDATE refresh_tokens SET expires_at = now() - interval '1 second' WHERE token_hash = $1", [hash(refreshToken)]);
    expect((await svc.refresh(refreshToken)).status).toBe(401);
  });

  it('AS-5, SC-013: a permission granted mid-shift appears on the next renewal, with no new sign-in', async () => {
    const r = await receptionist();
    const signedIn = await svc.session(r, r.secret);
    expect((await svc.w.tokens.verify(signedIn.accessToken)).perms).toEqual([]);

    await svc.owner.query(
      `INSERT INTO staff_permissions (tenant_id, staff_id, permission_id)
       SELECT $1, $2, id FROM permissions WHERE code = 'clients.create'`,
      [r.tenant.tenantId, r.owner.staffId],
    );
    const renewed = (await (await svc.refresh(signedIn.refreshToken)).json()) as { accessToken: string };
    expect((await svc.w.tokens.verify(renewed.accessToken)).perms).toEqual(['clients.create']);
  });

  it('AS-4: sign-out retires the token and records it once', async () => {
    const r = await receptionist();
    const { refreshToken } = await svc.session(r, r.secret);
    expect((await svc.revoke(refreshToken)).status).toBe(204);
    expect((await svc.revoke(refreshToken)).status).toBe(204);
    expect((await svc.refresh(refreshToken)).status).toBe(401);

    const { rows } = await svc.owner.query('SELECT revoked_reason FROM refresh_tokens WHERE token_hash = $1', [hash(refreshToken)]);
    expect(rows[0].revoked_reason).toBe('SIGNED_OUT');
    expect(await svc.notices(r.tenant.tenantId, 'auth.session.revoked')).toEqual([
      expect.objectContaining({ actorType: 'STAFF', actorStaffId: r.owner.staffId, payload: { staffId: r.owner.staffId, reason: 'SIGNED_OUT' } }),
    ]);
  });
});
