import { randomUUID } from 'node:crypto';
import { Secret } from '../../src/common/sensitive/secret';
import { SecretsHarness } from '../secrets/harness';
import { RunningService, type Gym } from '../support/service';
import type { StubPerson } from '../support/stubs';

/**
 * 013 US7 (FR-026, FR-027, R-911): a client changes their own email. Asking
 * answers the same whatever the address; the old address signs in until the
 * link sent to the new one is followed, the new one after; a taken address is
 * refused only then, without naming who holds it.
 */
describe('email change (013 US7)', () => {
  let svc: RunningService;
  let owner: Gym & { secret: string };

  beforeAll(async () => {
    svc = await RunningService.start();
    owner = await svc.activatedOwner();
  });

  afterAll(() => svc.close());

  const asGym = (person: StubPerson) => ({ tenant: owner.tenant, owner: { ...person } }) as Gym;
  const sent = async (type: string, to: string) =>
    (await svc.pendingDeliveries(owner.tenant.tenantId)).filter((d) => d.type === type && d.to === to);
  const ask = (token: string, newEmail: string) => svc.authed(token, '/api/v1/me/email-change', { method: 'POST', body: { newEmail } });
  const confirm = (capability: string) =>
    svc.api('/api/v1/auth/email-change/confirm', { method: 'POST', body: { tenantSlug: owner.tenant.slug, capability } });

  async function client(secret: string): Promise<StubPerson> {
    const person = svc.stubs.addClient(owner.tenant.tenantId);
    await svc.owner.query(
      `INSERT INTO credentials (tenant_id, user_id, client_id, client_access_given_at, password_hash) VALUES ($1, $2, $3, now(), $4)`,
      [owner.tenant.tenantId, person.userId, person.clientId, await svc.w.password.hash(new Secret(secret))],
    );
    return person;
  }

  it('the old address signs in until the link is followed, the new one after, and every session ends', async () => {
    const secret = `email change ${randomUUID()}`;
    const person = await client(secret);
    const oldEmail = person.email;
    const newEmail = `new-${randomUUID().slice(0, 8)}@example.test`;
    const session = await svc.session(asGym(person), secret);

    const asked = await ask(session.accessToken, newEmail);
    expect(asked.status).toBe(202);
    expect(await asked.json()).toEqual({});
    const [link] = await sent('EMAIL_CHANGE_CONFIRMATION', newEmail);
    expect(link).toMatchObject({ variables: { gymName: owner.tenant.name, gymSlug: owner.tenant.slug } });
    const [notice] = await sent('EMAIL_CHANGE_NOTICE', oldEmail);
    expect(notice.capability).toBeUndefined();
    // The address rests sealed: not in clear in the capability row.
    const { rows } = await svc.owner.query(`SELECT pending_email FROM secret_capabilities WHERE occasion = 'EMAIL_CHANGE'`);
    expect(rows.some((r: { pending_email: Buffer }) => r.pending_email.includes(Buffer.from(newEmail)))).toBe(false);

    // Not yet: the old address is still theirs.
    expect((await svc.signIn(asGym(person), secret)).status).toBe(200);
    // An email-change link never sets a password.
    const asSecret = await svc.api('/api/v1/auth/secret', {
      method: 'POST',
      body: { tenantSlug: owner.tenant.slug, capability: link.capability, email: oldEmail, secret: 'taken over by the link' },
    });
    expect(asSecret.status).toBe(401);

    const h = new SecretsHarness();
    h.watch(link.capability, newEmail);
    h.captureOutput();
    try {
      expect((await confirm(link.capability!)).status).toBe(204);
      expect((await confirm(link.capability!)).status).toBe(410);
    } finally {
      h.stopCapturing();
    }
    h.assertClean('email change confirmation');

    expect((await svc.refresh(session.refreshToken)).status).toBe(401);
    expect((await svc.signIn({ tenant: owner.tenant, owner: { ...person, email: oldEmail } } as Gym, secret)).status).toBe(401);
    expect((await svc.signIn({ tenant: owner.tenant, owner: { ...person, email: newEmail } } as Gym, secret)).status).toBe(200);
  });

  it('a taken address gets the same 202, and is refused at the link with the one neutral answer', async () => {
    const secret = `email taken ${randomUUID()}`;
    const person = await client(secret);
    const holder = svc.stubs.addClient(owner.tenant.tenantId);
    const free = `free-${randomUUID().slice(0, 8)}@example.test`;
    const { accessToken } = await svc.session(asGym(person), secret);

    const takenAsk = await ask(accessToken, holder.email);
    const freeAsk = await ask(accessToken, free);
    expect([takenAsk.status, await takenAsk.text()]).toEqual([freeAsk.status, await freeAsk.text()]);

    // The free request superseded the taken one; ask for the taken one again to follow its link.
    expect((await ask(accessToken, holder.email)).status).toBe(202);
    const links = await sent('EMAIL_CHANGE_CONFIRMATION', holder.email);
    const refused = await confirm(links[links.length - 1].capability!);
    expect(refused.status).toBe(410);
    const body = await refused.text();
    expect(body).toContain('link-not-usable');
    expect(body).not.toContain(holder.email);
    expect(person.email).not.toBe(holder.email);
    expect((await confirm(links[0].capability!)).status).toBe(410); // superseded: the same answer
    expect((await confirm('not-a-capability')).status).toBe(410);
  });

  it('a staff session cannot ask; an unknown gym in the link is the same 410', async () => {
    const staff = await svc.session(owner, owner.secret);
    expect((await ask(staff.accessToken, `x-${randomUUID().slice(0, 8)}@example.test`)).status).toBe(401);
    const res = await svc.api('/api/v1/auth/email-change/confirm', { method: 'POST', body: { tenantSlug: 'no-such-gym', capability: 'x' } });
    expect(res.status).toBe(410);
  });
});
