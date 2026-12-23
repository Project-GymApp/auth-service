import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { type JWTPayload, jwtVerify, type KeyLike } from 'jose';

export type Mode = 'answer' | 'refuse' | 'hang';

export interface StubTenant {
  tenantId: string;
  slug: string;
  name: string;
  status: string;
  provisioningState: string;
}

export interface StubPerson {
  tenantId: string;
  email: string;
  userId: string;
  staffId: string | null;
  staffStatus: string | null;
  active: boolean;
  clientId: string | null;
  clientStatus: string | null;
  displayName: string;
}

export interface StubRegistration {
  tenantId: string;
  link: string;
  email: string;
  firstName: string;
  lastName: string;
  planId: string | null;
  branchId: string | null;
  confirmed: StubPerson | null;
  closed: boolean;
}

export interface Recorded {
  service: 'people' | 'organization';
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

export class Stubs {
  readonly tenants: StubTenant[] = [];
  readonly persons: StubPerson[] = [];
  readonly registrations: StubRegistration[] = [];
  readonly requests: Recorded[] = [];
  readonly mode: Record<'people' | 'organization', Mode> = { people: 'answer', organization: 'answer' };
  override?: (service: 'people' | 'organization', path: string) => [number, unknown] | undefined;
  publicKey?: (kid: string) => KeyLike | undefined;

  private servers: Server[] = [];
  peopleUrl = '';
  organizationUrl = '';

  static async start(ports: { people?: number; organization?: number } = {}): Promise<Stubs> {
    const s = new Stubs();
    s.peopleUrl = await s.listen('people', ports.people ?? 0, (req, body) => s.people(req, body));
    s.organizationUrl = await s.listen('organization', ports.organization ?? 0, (req) => s.organization(req));
    return s;
  }

  addTenant(over: Partial<StubTenant> = {}): StubTenant {
    const t: StubTenant = {
      tenantId: randomUUID(),
      slug: `gym-${randomUUID().slice(0, 8)}`,
      name: 'Gimnasio Norte',
      status: 'ACTIVE',
      provisioningState: 'COMPLETE',
      ...over,
    };
    this.tenants.push(t);
    return t;
  }

  addStaff(tenantId: string, over: Partial<StubPerson> = {}): StubPerson {
    const p: StubPerson = {
      tenantId,
      email: `staff-${randomUUID().slice(0, 8)}@example.test`,
      userId: randomUUID(),
      staffId: randomUUID(),
      staffStatus: 'ACTIVE',
      active: true,
      clientId: null,
      clientStatus: null,
      displayName: 'Ana Pérez',
      ...over,
    };
    this.persons.push(p);
    return p;
  }

  addClient(tenantId: string, over: Partial<StubPerson> = {}): StubPerson {
    return this.addStaff(tenantId, {
      email: `client-${randomUUID().slice(0, 8)}@example.test`,
      staffId: null,
      staffStatus: null,
      active: false,
      clientId: randomUUID(),
      clientStatus: 'ACTIVE',
      displayName: 'Laura Gómez',
      ...over,
    });
  }

  addRegistration(tenantId: string, over: Partial<StubRegistration> = {}): StubRegistration {
    const r: StubRegistration = {
      tenantId,
      link: `registration-link-${randomUUID()}`,
      email: `new-${randomUUID().slice(0, 8)}@example.test`,
      firstName: 'Laura',
      lastName: 'Gómez',
      planId: null,
      branchId: null,
      confirmed: null,
      closed: false,
      ...over,
    };
    this.registrations.push(r);
    return r;
  }

  private registration(act: string, tenantId: unknown, link?: string): [number, unknown] {
    if (typeof tenantId !== 'string') return [400, { title: 'tenant header missing' }];
    const r = this.registrations.find((x) => x.tenantId === tenantId && x.link === link && !x.closed);
    if (!r || (act === 'resolve' && r.confirmed)) return [404, { title: 'not found' }];
    const known = this.persons.find((x) => x.tenantId === tenantId && x.email.toLowerCase() === r.email.toLowerCase());
    if (act === 'resolve') {
      return [200, { person: known ? (known.clientId ? 'CLIENT' : 'STAFF') : 'NEW', userId: known?.userId ?? null, firstName: r.firstName, lastName: r.lastName, email: r.email }];
    }
    r.confirmed ??= known ?? this.addClient(tenantId, { email: r.email });
    r.confirmed.clientId ??= randomUUID();
    r.confirmed.clientStatus ??= 'ACTIVE';
    return [200, { userId: r.confirmed.userId, clientId: r.confirmed.clientId, email: r.email, planId: r.planId, branchId: r.branchId }];
  }

  async stop(): Promise<void> {
    await Promise.all(
      this.servers.map((srv) => {
        srv.closeAllConnections();
        return new Promise<void>((r) => srv.close(() => r()));
      }),
    );
  }

  private listen(
    service: 'people' | 'organization',
    port: number,
    handle: (req: IncomingMessage, body: string) => [number, unknown],
  ): Promise<string> {
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        this.requests.push({ service, method: req.method ?? '', path: req.url ?? '', headers: req.headers, body });
        if (this.mode[service] === 'hang') return;
        if (this.mode[service] === 'refuse') return send(res, 503, { title: 'unavailable' });
        void this.authorized(service, req).then((refusal) => {
          if (refusal) return send(res, refusal, { title: refusal === 401 ? 'unauthorized' : 'forbidden' });
          const [status, payload] = this.override?.(service, req.url ?? '') ?? handle(req, body);
          send(res, status, payload);
        });
      });
    });
    this.servers.push(server);
    return new Promise((resolve) =>
      server.listen(port, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)),
    );
  }

  private async authorized(service: 'people' | 'organization', req: IncomingMessage): Promise<number | undefined> {
    if (!this.publicKey) return undefined;
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (!token) return 401;
    let claims: JWTPayload;
    try {
      ({ payload: claims } = await jwtVerify(
        token,
        (header) => {
          const key = header.kid ? this.publicKey!(header.kid) : undefined;
          if (!key) throw new Error('unknown key');
          return key;
        },
        { algorithms: ['RS256'], issuer: 'virtue-auth', audience: service, typ: 'svc+jwt', clockTolerance: 30 },
      ));
    } catch {
      return 401;
    }
    if (claims.token_use !== 'service') return 401;
    const scopes = String(claims.scope ?? '').split(' ');
    return scopes.includes(scopeOf(service, req.url ?? '', req.method)) ? undefined : 403;
  }

  private people(req: IncomingMessage, body: string): [number, unknown] {
    const url = req.url ?? '';
    if (req.method === 'POST' && url === '/internal/v1/people/resolve-login') {
      const { tenantId, email } = JSON.parse(body || '{}') as { tenantId?: string; email?: string };
      const p = this.persons.find((x) => x.tenantId === tenantId && x.email && x.email.toLowerCase() === email?.toLowerCase());
      return [
        200,
        p
          ? { found: true, userId: p.userId, staffId: p.staffId, staffStatus: p.staffStatus, clientId: p.clientId, clientStatus: p.clientStatus }
          : { found: false },
      ];
    }
    const registration = /^\/internal\/v1\/registrations\/(resolve|confirm)$/.exec(url);
    if (req.method === 'POST' && registration) {
      return this.registration(registration[1], req.headers['x-virtue-tenant-id'], (JSON.parse(body || '{}') as { link?: string }).link);
    }
    const clientEmail = /^\/internal\/v1\/clients\/([^/]+)\/email$/.exec(url);
    if (req.method === 'GET' && clientEmail) {
      const tenantId = req.headers['x-virtue-tenant-id'];
      if (typeof tenantId !== 'string') return [400, { title: 'tenant header missing' }];
      const p = this.persons.find((x) => x.tenantId === tenantId && x.clientId === clientEmail[1]);
      return p
        ? [200, { clientId: p.clientId, userId: p.userId, email: p.email || null, displayName: p.displayName, status: p.clientStatus }]
        : [404, { title: 'not found' }];
    }
    if (req.method === 'PUT' && clientEmail) {
      const tenantId = req.headers['x-virtue-tenant-id'];
      if (typeof tenantId !== 'string') return [400, { title: 'tenant header missing' }];
      const { email } = JSON.parse(body || '{}') as { email?: string };
      const p = this.persons.find((x) => x.tenantId === tenantId && x.clientId === clientEmail[1]);
      if (!p || !email) return [404, { title: 'not found' }];
      if (this.persons.some((x) => x !== p && x.tenantId === tenantId && x.email?.toLowerCase() === email.toLowerCase())) {
        return [409, { type: 'https://virtue.app/errors/already-registered' }];
      }
      p.email = email;
      return [204, null];
    }
    const active = /^\/internal\/v1\/staff\/([^/]+)\/active$/.exec(url);
    if (req.method === 'GET' && active) {
      const tenantId = req.headers['x-virtue-tenant-id'];
      if (typeof tenantId !== 'string') return [400, { title: 'tenant header missing' }];
      const p = this.persons.find((x) => x.tenantId === tenantId && x.staffId === active[1]);
      return p ? [200, { staffId: p.staffId, userId: p.userId, active: p.active }] : [404, { title: 'not found' }];
    }
    return [404, { title: 'no such route' }];
  }

  private organization(req: IncomingMessage): [number, unknown] {
    const url = decodeURIComponent(req.url ?? '');
    const status = (t?: StubTenant): [number, unknown] =>
      t
        ? [200, { tenantId: t.tenantId, status: t.status, provisioningState: t.provisioningState, usable: t.status === 'ACTIVE' && t.provisioningState === 'COMPLETE' }]
        : [404, { title: 'not found' }];

    let m = /^\/internal\/v1\/tenants\/by-slug\/([^/]+)$/.exec(url);
    if (m) return status(this.tenants.find((t) => t.slug.toLowerCase() === m![1].toLowerCase()));
    m = /^\/internal\/v1\/tenants\/([^/]+)\/status$/.exec(url);
    if (m) return status(this.tenants.find((t) => t.tenantId === m![1]));
    m = /^\/internal\/v1\/tenants\/([^/]+)\/identity$/.exec(url);
    if (m) {
      const t = this.tenants.find((x) => x.tenantId === m![1]);
      return t ? [200, { tenantId: t.tenantId, name: t.name, slug: t.slug }] : [404, { title: 'not found' }];
    }
    return [404, { title: 'no such route' }];
  }
}

function send(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(payload));
}

function scopeOf(service: 'people' | 'organization', url: string, method?: string): string {
  if (service === 'people') {
    if (url.endsWith('/resolve-login')) return 'people:resolve-login';
    if (url.includes('/registrations/')) return 'people:registration-confirm';
    if (/\/clients\/[^/]+\/email$/.test(url)) return method === 'PUT' ? 'people:client-email-set' : 'people:client-email-read';
    return 'people:staff-active';
  }
  if (url.includes('/by-slug/')) return 'organization:tenant-by-slug';
  return url.endsWith('/identity') ? 'organization:tenant-identity' : 'organization:tenant-status';
}
