import type { Grant } from './interfaces/grant.interface';

/**
 * Who may call what - and nothing else. A caller gets a token only for an
 * audience and scopes listed here.
 *
 * Code, not configuration, on purpose: the platform fixes this table, and a
 * new service adds its rows with the contracts it serves. A row is
 * a reviewed change that ships with the contract it serves; a deploy cannot
 * widen it.
 */
export const GRANTS: readonly Grant[] = [
  { client: 'auth', audience: 'people', scopes: ['people:resolve-login', 'people:staff-active', 'people:client-email-read', 'people:client-email-set'] },
  {
    client: 'auth',
    audience: 'organization',
    scopes: ['organization:tenant-status', 'organization:tenant-by-slug', 'organization:tenant-identity'],
  },
  { client: 'organization', audience: 'people', scopes: ['people:staff-active'] }, // owner and branch-manager assignment
  // Membership & Billing: the client at a sale and on a receipt, the gym on a receipt, sale terms and a branch's offer at a sale.
  { client: 'billing', audience: 'people', scopes: ['people:person-summary'] },
  { client: 'billing', audience: 'organization', scopes: ['organization:tenant-identity', 'organization:branches-list'] },
  { client: 'billing', audience: 'catalog', scopes: ['catalog:purchasable-terms', 'catalog:branch-plans'] },
  // Reporting: read-only, every source it composes from.
  { client: 'reporting', audience: 'people', scopes: ['people:person-summaries', 'people:clients-list'] },
  { client: 'reporting', audience: 'organization', scopes: ['organization:branches-list'] },
  {
    client: 'reporting',
    audience: 'billing',
    scopes: ['billing:client-memberships', 'billing:expiring-memberships', 'billing:payments', 'billing:enrollments', 'billing:movements'],
  },
  { client: 'reporting', audience: 'audit', scopes: ['audit:activity-read'] },
  // Platform Subscription: the sign-up's five steps, suspension, availability, attach.
  {
    client: 'platform-subscription',
    audience: 'organization',
    scopes: [
      'organization:tenant-provision',
      'organization:tenant-complete',
      'organization:tenant-suspension',
      'organization:slug-check',
      'organization:tenant-status', // on attach
    ],
  },
  { client: 'platform-subscription', audience: 'people', scopes: ['people:owner-create'] },
  { client: 'platform-subscription', audience: 'auth', scopes: ['auth:owner-provision'] },
  // Organization asks for the entitlements before it completes any gym.
  { client: 'organization', audience: 'platform-subscription', scopes: ['subscription:entitlements'] },
  // Scheduling (014): a client's status, names on lists, a leader at write, a cancellation email's address;
  // the gym's name and branch names; booking eligibility.
  {
    client: 'scheduling',
    audience: 'people',
    scopes: ['people:person-summary', 'people:person-summaries', 'people:staff-active', 'people:client-email-read'],
  },
  { client: 'scheduling', audience: 'organization', scopes: ['organization:tenant-identity', 'organization:branches-list'] },
  { client: 'scheduling', audience: 'billing', scopes: ['billing:booking-eligibility'] },
  // Catalog checks the activities a plan includes (014 C34).
  { client: 'catalog', audience: 'scheduling', scopes: ['scheduling:activity-read'] },
];
