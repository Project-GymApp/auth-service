export type LoginIdentity =
  | { found: true; userId: string; staffId: string | null; staffStatus: string | null }
  | { found: false };
