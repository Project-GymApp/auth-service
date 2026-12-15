/** Who a session is opened for: a staff member, or a client (013) - never both. */
export type SessionSubject =
  | { readonly tenantId: string; readonly userId: string; readonly staffId: string }
  | { readonly tenantId: string; readonly userId: string; readonly clientId: string };
