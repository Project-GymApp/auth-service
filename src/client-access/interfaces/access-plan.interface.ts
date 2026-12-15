import type { EmailAddress } from '../../common/sensitive/email-address';

/** What People and Organization said, gathered before the transaction that gives access. */
export interface AccessPlan {
  readonly tenantId: string;
  readonly clientId: string;
  readonly userId: string;
  readonly email: EmailAddress;
  readonly displayName: string;
  readonly gymName: string;
  readonly gymSlug: string;
}
