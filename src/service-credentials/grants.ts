/**
 * 001 C21, *Who may call what* - and only that table. A caller gets a token
 * only for an audience and scopes listed here.
 *
 * Code, not configuration, on purpose: C21 fixes this table "and nothing
 * else", and a future service adds its rows in its own specification. A row is
 * a reviewed change that ships with the contract it serves; a deploy cannot
 * widen it.
 */
export interface Grant {
  readonly client: string;
  readonly audience: string;
  readonly scopes: readonly string[];
}

export const GRANTS: readonly Grant[] = [
  { client: 'auth', audience: 'people', scopes: ['people:resolve-login', 'people:staff-active'] }, // C1, C4
  {
    client: 'auth',
    audience: 'organization',
    scopes: ['organization:tenant-status', 'organization:tenant-by-slug', 'organization:tenant-identity'], // C7, C7a, C18
  },
  { client: 'organization', audience: 'people', scopes: ['people:staff-active'] }, // C4: owner and branch-manager assignment
  // Membership & Billing (008 contracts/calls.md): C2 at a sale and on a receipt; C18 on a receipt; C8, C9 at a sale.
  { client: 'billing', audience: 'people', scopes: ['people:person-summary'] },
  { client: 'billing', audience: 'organization', scopes: ['organization:tenant-identity'] },
  { client: 'billing', audience: 'catalog', scopes: ['catalog:purchasable-terms', 'catalog:branch-plans'] },
  // Reporting (009 contracts/sources.md): read-only, every source it composes from.
  { client: 'reporting', audience: 'people', scopes: ['people:person-summaries', 'people:clients-list'] },
  { client: 'reporting', audience: 'organization', scopes: ['organization:branches-list'] },
  {
    client: 'reporting',
    audience: 'billing',
    scopes: ['billing:client-memberships', 'billing:expiring-memberships', 'billing:payments', 'billing:enrollments', 'billing:movements'],
  },
  { client: 'reporting', audience: 'audit', scopes: ['audit:activity-read'] },
  // Platform Subscription (010 contracts/calls.md): the sign-up's five steps, suspension, availability, attach.
  {
    client: 'platform-subscription',
    audience: 'organization',
    scopes: [
      'organization:tenant-provision', // C27
      'organization:tenant-complete', // C28
      'organization:tenant-suspension', // C29
      'organization:slug-check', // C30
      'organization:tenant-status', // C7, on attach
    ],
  },
  { client: 'platform-subscription', audience: 'people', scopes: ['people:owner-create'] }, // C31
  { client: 'platform-subscription', audience: 'auth', scopes: ['auth:owner-provision'] }, // C32
  // Organization asks C10 before it completes any gym.
  { client: 'organization', audience: 'platform-subscription', scopes: ['subscription:entitlements'] },
];
