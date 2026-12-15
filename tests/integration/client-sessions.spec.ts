import { createHash, randomUUID } from 'node:crypto';
import { Secret } from '../../src/common/sensitive/secret';
import { RunningService, type Gym } from '../support/service';

/**
 * 013: client credentials and client sessions.
 *
 * A credential serves one person as staff, as a client, or as both; a session
 * is always one profile. A client session carries no permission, and its
 * renewal window slides: each renewal starts a fresh 30 days.
 */
describe('client sessions (013)', () => {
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
  });

  const hash = (token: string) => createHash('sha256').update(token).digest();
  const claimsOf = (token: string) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) as Record<string, unknown>;

  /** A client of `owner`'s gym with access and a password set. */
  async function client(over: { staff?: boolean } = {}) {
    const person = over.staff
      ? svc.stubs.addStaff(owner.tenant.tenantId, { clientId: randomUUID(), clientStatus: 'ACTIVE' })
      : svc.stubs.addClient(owner.tenant.tenantId);
    const secret = `client secret ${randomUUID()}`;
    await svc.owner.query(
      `INSERT INTO credentials (tenant_id, user_id, staff_id, client_id, client_access_given_at, password_hash)
       VALUES ($1, $2, $3, $4, now(), $5)`,
      [owner.tenant.tenantId, person.userId, person.staffId, person.clientId, await svc.w.password.hash(new Secret(secret))],
    );
    return { gym: { tenant: owner.tenant, owner: person } as Gym, person, secret };
  }

  const signIn = (gym: Gym, password: string, profile?: string) =>
    svc.api('/api/v1/auth/sign-in', {
      method: 'POST',
      body: { tenantSlug: gym.tenant.slug, email: gym.owner.email, password, ...(profile ? { profile } : {}) },
    });

  describe('schema', () => {
    it('a credential must serve at least one profile', async () => {
      await expect(
        svc.owner.query('INSERT INTO credentials (tenant_id, user_id) VALUES ($1, $2)', [owner.tenant.tenantId, randomUUID()]),
      ).rejects.toThrow(/credentials_profile/);
    });

    it('a refresh token belongs to exactly one profile', async () => {
      const both = svc.owner.query(
        `INSERT INTO refresh_tokens (tenant_id, staff_id, client_id, token_hash, expires_at)
         VALUES ($1, $2, $3, $4, now() + interval '1 hour')`,
        [owner.tenant.tenantId, randomUUID(), randomUUID(), hash(randomUUID())],
      );
      await expect(both).rejects.toThrow(/refresh_tokens_subject/);
      const neither = svc.owner.query(
        `INSERT INTO refresh_tokens (tenant_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '1 hour')`,
        [owner.tenant.tenantId, hash(randomUUID())],
      );
      await expect(neither).rejects.toThrow(/refresh_tokens_subject/);
    });
  });

  it('a client signs in to a client session: client claim, no staff, no perms', async () => {
    const { gym, person, secret } = await client();
    const res = await signIn(gym, secret);
    expect(res.status).toBe(200);
    const { accessToken } = (await res.json()) as { accessToken: string };
    const claims = claimsOf(accessToken);
    expect(claims.client).toBe(person.clientId);
    expect(claims.tenant).toBe(owner.tenant.tenantId);
    expect(claims).not.toHaveProperty('staff');
    expect(claims).not.toHaveProperty('perms');
    await expect(svc.w.tokens.verifyClient(accessToken)).resolves.toMatchObject({ clientId: person.clientId });
    await expect(svc.w.tokens.verify(accessToken)).rejects.toThrow();
  });

  it('a client session renews for 30 days from each renewal, not from sign-in', async () => {
    const { gym, secret } = await client();
    const first = (await (await signIn(gym, secret)).json()) as { refreshToken: string };
    // Pretend the first token was issued 20 days ago.
    await svc.owner.query(`UPDATE refresh_tokens SET expires_at = now() + interval '10 days' WHERE token_hash = $1`, [
      hash(first.refreshToken),
    ]);
    const renewed = await svc.refresh(first.refreshToken);
    expect(renewed.status).toBe(200);
    const next = (await renewed.json()) as { accessToken: string; refreshToken: string };
    expect(claimsOf(next.accessToken)).not.toHaveProperty('perms');
    const { rows } = await svc.owner.query('SELECT expires_at FROM refresh_tokens WHERE token_hash = $1', [hash(next.refreshToken)]);
    const days = ((rows[0].expires_at as Date).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.99);
    expect(days).toBeLessThanOrEqual(30);
  });

  it('a lapsed client token cannot renew', async () => {
    const { gym, secret } = await client();
    const first = (await (await signIn(gym, secret)).json()) as { refreshToken: string };
    await svc.owner.query(`UPDATE refresh_tokens SET expires_at = now() - interval '1 second' WHERE token_hash = $1`, [
      hash(first.refreshToken),
    ]);
    expect((await svc.refresh(first.refreshToken)).status).toBe(401);
  });

  it('an inactive client cannot sign in or renew', async () => {
    const { gym, person, secret } = await client();
    const first = (await (await signIn(gym, secret)).json()) as { refreshToken: string };
    person.clientStatus = 'INACTIVE';
    expect((await signIn(gym, secret)).status).toBe(401);
    expect((await svc.refresh(first.refreshToken)).status).toBe(401);
  });

  it('a client whose access was withdrawn cannot renew', async () => {
    const { gym, person, secret } = await client();
    const first = (await (await signIn(gym, secret)).json()) as { refreshToken: string };
    await svc.owner.query('DELETE FROM credentials WHERE user_id = $1', [person.userId]);
    expect((await svc.refresh(first.refreshToken)).status).toBe(401);
  });

  describe('a person who is both staff and client (R-905)', () => {
    it('is asked to choose only after the password verifies, and each choice is one profile', async () => {
      const { gym, person, secret } = await client({ staff: true });

      const wrong = await signIn(gym, 'not the password at all');
      expect(wrong.status).toBe(401);

      const ask = await signIn(gym, secret);
      expect(ask.status).toBe(409);
      expect(await ask.json()).toMatchObject({ type: 'https://virtue.app/errors/profile-choice-required', profiles: ['STAFF', 'CLIENT'] });

      const asClient = claimsOf(((await (await signIn(gym, secret, 'CLIENT')).json()) as { accessToken: string }).accessToken);
      expect(asClient.client).toBe(person.clientId);
      expect(asClient).not.toHaveProperty('staff');

      const asStaff = claimsOf(((await (await signIn(gym, secret, 'STAFF')).json()) as { accessToken: string }).accessToken);
      expect(asStaff.staff).toBe(person.staffId);
      expect(asStaff).not.toHaveProperty('client');
    });

    it('naming a profile the person cannot use is the same refusal as a wrong password', async () => {
      const { gym, secret } = await client();
      const res = await signIn(gym, secret, 'STAFF');
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ type: 'https://virtue.app/errors/invalid-credentials' });
    });
  });

  it('a staff member with no client profile signs in exactly as before, naming no profile', async () => {
    const res = await signIn(owner, owner.secret);
    expect(res.status).toBe(200);
    expect(claimsOf(((await res.json()) as { accessToken: string }).accessToken).staff).toBe(owner.owner.staffId);
  });
});
