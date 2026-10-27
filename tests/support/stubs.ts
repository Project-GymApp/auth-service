import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';

/**
 * Stub People and Organization servers built from their published contracts
 * (001 synchronous-apis.md: C1, C4, C7, C7a, C18; research R-017).
 *
 * Each side can be told to answer, refuse (503) or hang past the caller's
 * timeout. Every request is recorded - path, headers and body - so the
 * contract tests can pin what Auth sends and the secrets suite can search it.
 */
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
  readonly requests: Recorded[] = [];
  readonly mode: Record<'people' | 'organization', Mode> = { people: 'answer', organization: 'answer' };
  /** Answers in place of the contract, for a provider misbehaving in a specific way. */
  override?: (service: 'people' | 'organization', path: string) => [number, unknown] | undefined;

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
      ...over,
    };
    this.persons.push(p);
    return p;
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
        if (this.mode[service] === 'hang') return; // never answers; the caller's timeout fires
        if (this.mode[service] === 'refuse') return send(res, 503, { title: 'unavailable' });
        const [status, payload] = this.override?.(service, req.url ?? '') ?? handle(req, body);
        send(res, status, payload);
      });
    });
    this.servers.push(server);
    return new Promise((resolve) =>
      server.listen(port, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)),
    );
  }

  private people(req: IncomingMessage, body: string): [number, unknown] {
    const url = req.url ?? '';
    if (req.method === 'POST' && url === '/internal/v1/people/resolve-login') {
      // C1: always 200.
      const { tenantId, email } = JSON.parse(body || '{}') as { tenantId?: string; email?: string };
      const p = this.persons.find((x) => x.tenantId === tenantId && x.email.toLowerCase() === email?.toLowerCase());
      return [200, p ? { found: true, userId: p.userId, staffId: p.staffId, staffStatus: p.staffStatus } : { found: false }];
    }
    const active = /^\/internal\/v1\/staff\/([^/]+)\/active$/.exec(url);
    if (req.method === 'GET' && active) {
      // C4: tenant header required; 404 for unknown or another tenant's.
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
