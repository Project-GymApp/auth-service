import type { Grant } from './interfaces/grant.interface';

export const GRANTS: readonly Grant[] = [
  { client: 'auth', audience: 'people', scopes: ['people:resolve-login', 'people:staff-active', 'people:client-email-read', 'people:client-email-set', 'people:registration-confirm'] },
  {
    client: 'auth',
    audience: 'organization',
    scopes: ['organization:tenant-status', 'organization:tenant-by-slug', 'organization:tenant-identity'],
  },
  { client: 'organization', audience: 'people', scopes: ['people:staff-active'] },
  { client: 'people', audience: 'organization', scopes: ['organization:public-page'] },
  { client: 'billing', audience: 'people', scopes: ['people:person-summary'] },
  {
    client: 'billing',
    audience: 'organization',
    scopes: ['organization:tenant-identity', 'organization:branches-list', 'organization:configuration-read'],
  },
  { client: 'billing', audience: 'catalog', scopes: ['catalog:purchasable-terms', 'catalog:branch-plans'] },
  { client: 'reporting', audience: 'people', scopes: ['people:person-summaries', 'people:clients-list'] },
  { client: 'reporting', audience: 'organization', scopes: ['organization:branches-list'] },
  {
    client: 'reporting',
    audience: 'billing',
    scopes: ['billing:client-memberships', 'billing:expiring-memberships', 'billing:payments', 'billing:enrollments', 'billing:movements'],
  },
  { client: 'reporting', audience: 'audit', scopes: ['audit:activity-read'] },
  {
    client: 'platform-subscription',
    audience: 'organization',
    scopes: [
      'organization:tenant-provision',
      'organization:tenant-complete',
      'organization:tenant-suspension',
      'organization:slug-check',
      'organization:tenant-status',
    ],
  },
  { client: 'platform-subscription', audience: 'people', scopes: ['people:owner-create'] },
  { client: 'platform-subscription', audience: 'auth', scopes: ['auth:owner-provision'] },
  { client: 'organization', audience: 'platform-subscription', scopes: ['subscription:entitlements'] },
  {
    client: 'scheduling',
    audience: 'people',
    scopes: ['people:person-summary', 'people:person-summaries', 'people:staff-active', 'people:client-email-read'],
  },
  {
    client: 'scheduling',
    audience: 'organization',
    scopes: ['organization:tenant-identity', 'organization:branches-list', 'organization:public-page'],
  },
  { client: 'scheduling', audience: 'billing', scopes: ['billing:booking-eligibility'] },
  { client: 'catalog', audience: 'scheduling', scopes: ['scheduling:activity-read'] },
  { client: 'catalog', audience: 'organization', scopes: ['organization:public-page', 'organization:branches-list'] },
  { client: 'payments', audience: 'billing', scopes: ['billing:order-read', 'billing:payment-announce', 'billing:gym-connect'] },
];
