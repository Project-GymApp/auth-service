/**
 * The paths FR-004 and SC-003-SC-006 require proven, success and failure
 * alike. Each phase that builds a path registers its scenario here: run the
 * path end to end under a SecretsHarness, drain the relay, assert clean and
 * assert delivery_outbox empty.
 */
export const REQUIRED_PATHS = [
  'provisioning (operator step 4)',
  'activation redemption',
  'sign-in: success',
  'sign-in: wrong password',
  'sign-in: unknown person',
  'sign-in: credential not set',
  'sign-in: locked',
  'sign-in: dependency unavailable',
  'renewal: success',
  'renewal: refused',
  'sign-out',
  'recovery: issued',
  'recovery: unknown person',
  'recovery redemption',
  'redemption: bad capability',
  'self-service change',
  'self-service change: wrong current secret',
  'staff deactivated',
] as const;

export type SecretsPath = (typeof REQUIRED_PATHS)[number];

export const SCENARIOS: Partial<Record<SecretsPath, () => Promise<void>>> = {};
