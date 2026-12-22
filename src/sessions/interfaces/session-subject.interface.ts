export type SessionSubject =
  | { readonly tenantId: string; readonly userId: string; readonly staffId: string }
  | { readonly tenantId: string; readonly userId: string; readonly clientId: string };
