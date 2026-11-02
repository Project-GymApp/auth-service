import { z } from 'zod';
import type { EmailAddress } from '../common/sensitive';
import { DependencyUnavailable, type HttpClient } from './http';

/**
 * People C1 and C4 (001 synchronous-apis.md).
 *
 * C1 names its tenant in the body - Auth has no session when it asks. C4
 * names it in X-Virtue-Tenant-Id. The address is revealed into exactly one
 * place, the C1 body, and nowhere else (FR-070). No secret travels either way.
 *
 * Every response is validated: an answer of the wrong shape is treated as no
 * answer, never as a guess.
 */
const loginIdentity = z.union([
  z.object({
    found: z.literal(true),
    userId: z.string().uuid(),
    staffId: z.string().uuid().nullable(),
    staffStatus: z.string().nullable(),
  }),
  z.object({ found: z.literal(false) }).passthrough(),
]);

const staffActive = z.object({ staffId: z.string().uuid(), userId: z.string().uuid(), active: z.boolean() });

export type LoginIdentity =
  | { found: true; userId: string; staffId: string | null; staffStatus: string | null }
  | { found: false };

export type StaffActive = { found: true; userId: string; active: boolean } | { found: false };

export class PeopleClient {
  constructor(private readonly http: HttpClient) {}

  /** C1. Always 200 at the provider; `found: false` is an answer, not a failure. */
  async resolveLogin(tenantId: string, email: EmailAddress): Promise<LoginIdentity> {
    const res = await this.http.request('POST', '/internal/v1/people/resolve-login', {
      body: JSON.stringify({ tenantId, email: email.reveal() }),
    });
    const parsed = res.status === 200 ? loginIdentity.safeParse(res.body) : undefined;
    if (!parsed?.success) throw new DependencyUnavailable('people');
    return parsed.data.found ? parsed.data : { found: false };
  }

  /** C4. 404 means not found or not in this tenant - one answer for both. */
  async staffActive(tenantId: string, staffId: string): Promise<StaffActive> {
    const res = await this.http.request('GET', `/internal/v1/staff/${encodeURIComponent(staffId)}/active`, {
      headers: { 'X-Virtue-Tenant-Id': tenantId },
    });
    if (res.status === 404) return { found: false };
    const parsed = res.status === 200 ? staffActive.safeParse(res.body) : undefined;
    if (!parsed?.success || parsed.data.staffId !== staffId) throw new DependencyUnavailable('people');
    return { found: true, userId: parsed.data.userId, active: parsed.data.active };
  }
}
