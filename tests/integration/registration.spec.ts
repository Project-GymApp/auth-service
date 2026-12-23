import { randomUUID } from 'node:crypto';
import { Secret } from '../../src/common/sensitive/secret';
import { expectConforms } from '../support/openapi';
import { RunningService, type Gym } from '../support/service';
import type { StubRegistration } from '../support/stubs';

const STATE = '/api/v1/auth/registration/state';
const CONFIRM = '/api/v1/auth/registration';
const PASSWORD = 'a password Laura chose';

describe('registering online (017 US1, US6)', () => {
  let svc: RunningService;
  let gym: Gym & { secret: string };

  beforeAll(async () => {
    svc = await RunningService.start();
    gym = await svc.activatedOwner();
  });
  afterAll(() => svc.close());
  afterEach(() => {
    svc.stubs.mode.people = 'answer';
    svc.stubs.override = undefined;
    gym.tenant.status = 'ACTIVE';
  });

  const state = (r: StubRegistration, tenantSlug = gym.tenant.slug) =>
    svc.api(STATE, { method: 'POST', body: { tenantSlug, capability: r.link } });
  const confirm = (r: StubRegistration, secret?: string, tenantSlug = gym.tenant.slug) =>
    svc.api(CONFIRM, { method: 'POST', body: { tenantSlug, capability: r.link, ...(secret === undefined ? {} : { secret }) } });
  const nextOf = async (r: StubRegistration) => ((await (await state(r)).json()) as { next: string }).next;
  const enter = (email: string, password = PASSWORD) => svc.signIn(gym, password, email);
  const given = async (clientId: string | null) =>
    (await svc.notices(gym.tenant.tenantId, 'auth.clientAccess.given')).filter((n) => n.payload.clientId === clientId);
  const credentialsOf = async (userId: string) =>
    (await svc.owner.query('SELECT * FROM credentials WHERE tenant_id = $1 AND user_id = $2', [gym.tenant.tenantId, userId])).rows as Record<string, unknown>[];
  const setPassword = async (password: string) => svc.w.password.hash(new Secret(password));

  describe('someone new', () => {
    it('the link names them; choosing a password creates one client who enters as one', async () => {
      const r = svc.stubs.addRegistration(gym.tenant.tenantId, { planId: randomUUID(), branchId: randomUUID() });
      for (let i = 0; i < 2; i++) {
        expect(await expectConforms(await state(r), 'POST', STATE)).toEqual({ next: 'CHOOSE_PASSWORD', firstName: 'Laura', lastName: 'Gómez', email: r.email });
      }
      expect(r.confirmed).toBeNull();

      const res = await confirm(r, PASSWORD);
      expect(res.status).toBe(200);
      expect(await expectConforms(res, 'POST', CONFIRM)).toEqual({ email: r.email, planId: r.planId, branchId: r.branchId });
      const signedIn = await enter(r.email);
      expect(signedIn.status).toBe(200);
      const { accessToken } = (await signedIn.json()) as { accessToken: string };
      await expect(svc.w.tokens.verifyClient(accessToken)).resolves.toMatchObject({ clientId: r.confirmed!.clientId });

      const notices = await given(r.confirmed!.clientId);
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({ actorType: 'SYSTEM', actorStaffId: null });
      expect((await state(r)).status).toBe(401);
    });

    it('without a plan or a branch the answer has neither', async () => {
      const r = svc.stubs.addRegistration(gym.tenant.tenantId);
      expect(await (await confirm(r, PASSWORD)).json()).toEqual({ email: r.email });
    });

    it('a password out of bounds, or none, is refused before anything is created and the link still works', async () => {
      const r = svc.stubs.addRegistration(gym.tenant.tenantId);
      for (const secret of [undefined, '', 'eleven char', 'x'.repeat(129)]) {
        const res = await confirm(r, secret);
        expect(res.status).toBe(422);
        expect(await expectConforms(res, 'POST', CONFIRM)).toMatchObject({ type: 'https://virtue.app/errors/secret-out-of-bounds' });
      }
      expect(r.confirmed).toBeNull();
      expect((await confirm(r, PASSWORD)).status).toBe(200);
    });

    it('People down before confirming, or its answer lost after, ends in one client who can enter', async () => {
      const before = svc.stubs.addRegistration(gym.tenant.tenantId);
      svc.stubs.mode.people = 'refuse';
      expect((await state(before)).status).toBe(503);
      expect((await confirm(before, PASSWORD)).status).toBe(503);
      svc.stubs.mode.people = 'answer';
      expect(before.confirmed).toBeNull();
      expect((await confirm(before, PASSWORD)).status).toBe(200);
      expect((await enter(before.email)).status).toBe(200);

      const after = svc.stubs.addRegistration(gym.tenant.tenantId);
      after.confirmed = svc.stubs.addClient(gym.tenant.tenantId, { email: after.email });
      expect(await credentialsOf(after.confirmed.userId)).toHaveLength(0);
      expect((await confirm(after, 'short')).status).toBe(422);
      expect((await confirm(after, PASSWORD)).status).toBe(200);
      expect((await enter(after.email)).status).toBe(200);
      expect(await given(after.confirmed.clientId)).toHaveLength(1);
    });

    it('twenty at once end in one credential, one notice and the password of one of them', async () => {
      const r = svc.stubs.addRegistration(gym.tenant.tenantId);
      const passwords = Array.from({ length: 20 }, (_, i) => `password number ${i} of twenty`);
      const answers = await Promise.all(passwords.map((p) => confirm(r, p)));
      expect(new Set(answers.map((a) => a.status))).toEqual(new Set([200, 401]));
      expect(answers.filter((a) => a.status === 200)).toHaveLength(1);
      expect(await credentialsOf(r.confirmed!.userId)).toHaveLength(1);
      expect(await given(r.confirmed!.clientId)).toHaveLength(1);
      expect((await enter(r.email, passwords[answers.findIndex((a) => a.status === 200)])).status).toBe(200);
    });

    it('one answer for a link that is unknown, of another gym, or of a gym that is not there or cannot be used', async () => {
      const r = svc.stubs.addRegistration(gym.tenant.tenantId);
      const other = await svc.activatedOwner();
      const bodies = new Set<string>();
      const refused = async (res: Response) => {
        expect(res.status).toBe(401);
        const { type, title, detail } = (await res.json()) as Record<string, string>;
        bodies.add(JSON.stringify({ type, title, detail }));
      };
      const unknown = { ...r, link: 'unknown' };
      for (const ask of [state, (x: StubRegistration, slug?: string) => confirm(x, PASSWORD, slug)]) {
        await refused(await ask(unknown));
        await refused(await ask(r, other.tenant.slug));
        await refused(await ask(r, 'nobody'));
        gym.tenant.status = 'SUSPENDED';
        await refused(await ask(r));
        gym.tenant.status = 'ACTIVE';
      }
      expect([...bodies]).toEqual([JSON.stringify({ type: 'https://virtue.app/errors/invalid-capability', title: 'Invalid or expired link', detail: undefined })]);
      expect(r.confirmed).toBeNull();
    });
  });

  describe('someone the gym already knows', () => {
    it('a client with a password is told to enter, and the link changes nothing', async () => {
      const client = svc.stubs.addClient(gym.tenant.tenantId);
      await svc.owner.query(
        'INSERT INTO credentials (tenant_id, user_id, client_id, client_access_given_at, password_hash) VALUES ($1, $2, $3, now(), $4)',
        [gym.tenant.tenantId, client.userId, client.clientId, await setPassword('the password they had')],
      );
      const [before] = await credentialsOf(client.userId);
      const r = svc.stubs.addRegistration(gym.tenant.tenantId, { email: client.email });
      expect(await nextOf(r)).toBe('ENTER');
      expect((await confirm(r, PASSWORD)).status).toBe(401);
      expect(r.confirmed).toBeNull();
      expect(await credentialsOf(client.userId)).toEqual([before]);
    });

    it('a client without access chooses a password', async () => {
      const client = svc.stubs.addClient(gym.tenant.tenantId);
      const r = svc.stubs.addRegistration(gym.tenant.tenantId, { email: client.email });
      expect(await nextOf(r)).toBe('CHOOSE_PASSWORD');
      expect((await confirm(r, PASSWORD)).status).toBe(200);
      expect((await enter(client.email)).status).toBe(200);
      expect(await given(client.clientId)).toHaveLength(1);
    });

    it('a client the desk gave access who never chose a password chooses it here, and that earlier link dies', async () => {
      const client = svc.stubs.addClient(gym.tenant.tenantId);
      const staff = await svc.token(gym, ['client_access.write']);
      expect((await svc.authed(staff, `/api/v1/clients/${client.clientId}/portal-access`, { method: 'POST' })).status).toBe(202);
      const activation = await svc.latestCapability(gym.tenant.tenantId);
      const r = svc.stubs.addRegistration(gym.tenant.tenantId, { email: client.email });
      expect(await nextOf(r)).toBe('CHOOSE_PASSWORD');
      expect((await confirm(r, PASSWORD)).status).toBe(200);
      expect(await given(client.clientId)).toHaveLength(1);
      const redeemed = await svc.api('/api/v1/auth/secret', {
        method: 'POST',
        body: { tenantSlug: gym.tenant.slug, capability: activation, email: client.email, secret: 'another password entirely' },
      });
      expect(redeemed.status).toBe(401);
      expect((await enter(client.email)).status).toBe(200);
    });

    it('staff keep their password, whatever is sent, and gain the client profile', async () => {
      const employee = await svc.employee(gym);
      const [before] = await credentialsOf(employee.owner.userId);
      const r = svc.stubs.addRegistration(gym.tenant.tenantId, { email: employee.owner.email });
      expect(await nextOf(r)).toBe('CONFIRM');
      expect((await confirm(r, 'short')).status).toBe(200);
      const [after] = await credentialsOf(employee.owner.userId);
      expect(after).toMatchObject({ staff_id: employee.owner.staffId, client_id: employee.owner.clientId, password_hash: before.password_hash });
      expect((await enter(employee.owner.email, employee.secret)).status).toBe(409);
      expect(await given(employee.owner.clientId)).toHaveLength(1);
    });

    it('staff who never chose a password choose it, and it is recorded as theirs', async () => {
      const person = svc.stubs.addStaff(gym.tenant.tenantId);
      await svc.owner.query('INSERT INTO credentials (tenant_id, user_id, staff_id) VALUES ($1, $2, $3)', [gym.tenant.tenantId, person.userId, person.staffId]);
      const r = svc.stubs.addRegistration(gym.tenant.tenantId, { email: person.email });
      expect(await nextOf(r)).toBe('CHOOSE_PASSWORD');
      expect((await confirm(r, PASSWORD)).status).toBe(200);
      expect((await svc.notices(gym.tenant.tenantId, 'auth.secret.changed')).filter((n) => n.payload.staffId === person.staffId)).toHaveLength(1);
      expect(await given(person.clientId)).toHaveLength(1);
    });

    it('after the gym withdraws the access, the link that gave it gives none back', async () => {
      const r = svc.stubs.addRegistration(gym.tenant.tenantId);
      expect((await confirm(r, PASSWORD)).status).toBe(200);
      const staff = await svc.token(gym, ['client_access.write']);
      expect((await svc.authed(staff, `/api/v1/clients/${r.confirmed!.clientId}/portal-access`, { method: 'DELETE' })).status).toBe(204);
      r.closed = true;
      expect((await confirm(r, PASSWORD)).status).toBe(401);
      expect((await enter(r.email)).status).toBe(401);
      expect(await credentialsOf(r.confirmed!.userId)).toHaveLength(0);
    });
  });
});
