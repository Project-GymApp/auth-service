import type { EmailAddress } from '../../common/sensitive/email-address';

export interface AccessPlan {
  readonly tenantId: string;
  readonly clientId: string;
  readonly userId: string;
  readonly email: EmailAddress;
  readonly displayName: string;
  readonly gymName: string;
  readonly gymSlug: string;
}
